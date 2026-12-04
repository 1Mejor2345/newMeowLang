import random
import os
import json
import base64
import logging
import tempfile
import threading
import time
import webbrowser
from flask import Flask, Blueprint, request, flash, session, redirect, jsonify, render_template, send_from_directory
try:
    import mysql.connector
    _HAS_MYSQL = True
except ImportError:
    _HAS_MYSQL = False
from werkzeug.security import generate_password_hash, check_password_hash
import requests
import re
from youtube_transcript_api import YouTubeTranscriptApi
from youtube_transcript_api._errors import IpBlocked, RequestBlocked, TranscriptsDisabled
import zhconv
from pypinyin import lazy_pinyin, Style
import datetime
from flask import Response
import sys
import sqlite3

# --- CONFIGURACIÓN CRÍTICA PARA RUTAS (LOCAL Y EXE) ---
def get_resource_path(relative_path):
    """ Devuelve la ruta absoluta correcta, ya sea en desarrollo o en el EXE """
    if getattr(sys, 'frozen', False):
        base_path = sys._MEIPASS
    else:
        base_path = os.path.dirname(os.path.abspath(__file__))
    return os.path.join(base_path, relative_path)

logging.basicConfig(level=logging.INFO)

app = Flask(__name__,
            template_folder=get_resource_path('templates'),
            static_folder=get_resource_path('static'))
app.secret_key = os.environ.get('SECRET_KEY') or os.environ.get('FLASK_SECRET_KEY') or 'meowlang-session-key-change-me'
auth_bp = Blueprint('auth', __name__)

def _is_vercel():
    return bool(os.environ.get('VERCEL') or os.environ.get('VERCEL_ENV'))

_BASE_DIR = os.path.dirname(os.path.abspath(__file__))

def _load_local_dotenv():
    env_path = os.path.join(_BASE_DIR, '.env')
    if not os.path.exists(env_path):
        return
    try:
        with open(env_path, encoding='utf-8') as f:
            for line in f:
                raw = line.strip()
                if not raw or raw.startswith('#') or '=' not in raw:
                    continue
                k, v = raw.split('=', 1)
                k = k.strip()
                v = v.strip().strip('"').strip("'")
                if k and k not in os.environ:
                    os.environ[k] = v
    except Exception as e:
        logging.warning(f'Could not read local .env: {e}')

_load_local_dotenv()

LOCAL_DB_PATH = '/tmp/meowlang_local.db' if _is_vercel() else os.path.join(_BASE_DIR, 'meowlang_local.db')
BUNDLED_CACHE_DB_PATH = os.path.join(_BASE_DIR, 'meowlang_cache.db')
CACHE_DB_PATH = '/tmp/meowlang_cache.db' if _is_vercel() else BUNDLED_CACHE_DB_PATH

_TURSO_SCHEMA_LOCK = threading.Lock()
_TURSO_INITIALIZED = False

def _get_turso_config():
    raw_url = (os.environ.get('TURSO_DATABASE_URL') or '').strip()
    if not raw_url:
        db_url = (os.environ.get('DATABASE_URL') or '').strip()
        if db_url.startswith(('libsql://', 'https://', 'http://')) and 'turso' in db_url:
            raw_url = db_url
    token = (os.environ.get('TURSO_AUTH_TOKEN') or '').strip()
    if not raw_url or not token:
        return None, None
    if raw_url.startswith('libsql://'):
        raw_url = 'https://' + raw_url[len('libsql://'):]
    return raw_url.rstrip('/'), token

def _turso_encode_arg(val):
    if val is None:
        return {'type': 'null'}
    if isinstance(val, bool):
        return {'type': 'integer', 'value': '1' if val else '0'}
    if isinstance(val, int):
        return {'type': 'integer', 'value': str(val)}
    if isinstance(val, float):
        return {'type': 'float', 'value': str(val)}
    if isinstance(val, (bytes, bytearray)):
        return {'type': 'blob', 'base64': base64.b64encode(bytes(val)).decode('ascii')}
    return {'type': 'text', 'value': str(val)}

def _turso_decode_cell(cell):
    ctype = cell.get('type')
    if ctype == 'null' or 'value' not in cell:
        return None
    val = cell.get('value')
    if ctype == 'integer':
        return int(val)
    if ctype == 'float':
        return float(val)
    if ctype == 'blob':
        return base64.b64decode(cell.get('base64', ''))
    return val

def _turso_pipeline(statements, timeout=8):
    endpoint_base, token = _get_turso_config()
    if not endpoint_base:
        raise RuntimeError('Turso is not configured.')
    reqs = [
        {
            'type': 'execute',
            'stmt': {
                'sql': sql,
                'args': [_turso_encode_arg(a) for a in (params or ())]
            }
        }
        for sql, params in statements
    ]
    reqs.append({'type': 'close'})
    resp = requests.post(
        f'{endpoint_base}/v2/pipeline',
        headers={'Authorization': f'Bearer {token}', 'Content-Type': 'application/json'},
        json={'requests': reqs},
        timeout=timeout
    )
    resp.raise_for_status()
    payload = resp.json()
    results = []
    for item in payload.get('results', []):
        if item.get('type') == 'error':
            msg = item.get('error', {}).get('message', 'Turso query error')
            raise RuntimeError(msg)
        if item.get('type') == 'ok' and 'result' in item.get('response', {}):
            raw_rows = item['response']['result'].get('rows', [])
            results.append([tuple(_turso_decode_cell(c) for c in row) for row in raw_rows])
    return results

def _ensure_turso_schema():
    global _TURSO_INITIALIZED
    if _TURSO_INITIALIZED:
        return
    with _TURSO_SCHEMA_LOCK:
        if _TURSO_INITIALIZED:
            return
        stmts = [
            ("""CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                email TEXT UNIQUE NOT NULL,
                username TEXT UNIQUE NOT NULL,
                password TEXT NOT NULL
            )""", ()),
            ("""CREATE TABLE IF NOT EXISTS leaderboard (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL,
                youtube_link TEXT NOT NULL,
                correct_count INTEGER NOT NULL,
                total_transcripts INTEGER NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )""", ()),
            ("""CREATE TABLE IF NOT EXISTS transcript_cache (
                video_id TEXT NOT NULL,
                lang TEXT NOT NULL,
                source TEXT NOT NULL,
                items_json TEXT NOT NULL,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (video_id, lang)
            )""", ())
        ]
        # Seed pre-extracted transcripts from bundled SQLite cache once so Vercel serves them fast
        if os.path.exists(BUNDLED_CACHE_DB_PATH):
            try:
                sconn = sqlite3.connect(f'file:{BUNDLED_CACHE_DB_PATH}?mode=ro', uri=True)
                rows = sconn.execute(
                    'SELECT video_id, lang, source, items_json FROM transcript_cache'
                ).fetchall()
                sconn.close()
                for vid, lg, src, ijson in rows:
                    stmts.append((
                        'INSERT OR IGNORE INTO transcript_cache (video_id, lang, source, items_json) VALUES (?, ?, ?, ?)',
                        (vid, lg, src, ijson)
                    ))
            except Exception as seed_err:
                logging.warning(f'Turso cache seed skipped: {seed_err}')
        _turso_pipeline(stmts)
        _TURSO_INITIALIZED = True

class _TursoCompatCursor:
    def __init__(self):
        self._rows = []
        self._idx = 0

    def execute(self, query, params=()):
        res = _turso_pipeline([(query.replace('%s', '?'), params)])
        self._rows = res[0] if res else []
        self._idx = 0
        return self

    def fetchone(self):
        if self._idx < len(self._rows):
            row = self._rows[self._idx]
            self._idx += 1
            return row
        return None

    def fetchall(self):
        rows = self._rows[self._idx:]
        self._idx = len(self._rows)
        return rows

class _TursoCompatConn:
    def __init__(self):
        _ensure_turso_schema()

    def cursor(self):
        return _TursoCompatCursor()

    def commit(self):
        pass

    def close(self):
        pass

def _init_sqlite(conn):
    conn.execute("""
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            email TEXT UNIQUE NOT NULL,
            username TEXT UNIQUE NOT NULL,
            password TEXT NOT NULL
        )
    """)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS leaderboard (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL,
            youtube_link TEXT NOT NULL,
            correct_count INTEGER NOT NULL,
            total_transcripts INTEGER NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    conn.commit()

class _SQLiteCompatCursor:
    def __init__(self, cursor):
        self._cursor = cursor

    def execute(self, query, params=()):
        return self._cursor.execute(query.replace('%s', '?'), params)

    def fetchone(self):
        return self._cursor.fetchone()

    def fetchall(self):
        return self._cursor.fetchall()

class _SQLiteCompatConn:
    def __init__(self, path):
        self._conn = sqlite3.connect(path)
        _init_sqlite(self._conn)

    def cursor(self):
        return _SQLiteCompatCursor(self._conn.cursor())

    def commit(self):
        self._conn.commit()

    def close(self):
        self._conn.close()

# --- CONEXIÓN A LA BASE DE DATOS ---
def get_db_connection():
    endpoint_base, token = _get_turso_config()
    if endpoint_base and token:
        try:
            return _TursoCompatConn()
        except Exception as e:
            logging.error(f"Turso unavailable ({e}); falling back to local SQLite DB.")
    if os.environ.get('MEOW_USE_MYSQL') == '1' and _HAS_MYSQL:
        try:
            conn = mysql.connector.connect(
                host=os.environ.get('MYSQL_HOST', 'sql5.freesqldatabase.com'),
                user=os.environ.get('MYSQL_USER', 'sql5816724'),
                password=os.environ.get('MYSQL_PASSWORD', ''),
                database=os.environ.get('MYSQL_DATABASE', 'sql5816724'),
                port=int(os.environ.get('MYSQL_PORT', 3306)),
                connection_timeout=4,
                use_pure=True
            )
            if conn.is_connected():
                return conn
        except Exception as e:
            logging.warning(f"MySQL unavailable ({e}); using local SQLite DB.")
    return _SQLiteCompatConn(LOCAL_DB_PATH)

_TITLE_CACHE = {}
_VIDEO_META_CACHE = {}

_YT_WATCH_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Accept-Language': 'en-US,en;q=0.9',
}

def _parse_iso_duration(iso_str):
    """Parse an ISO-8601 duration string (e.g. PT4M25S) into integer seconds."""
    m = re.match(r'PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?', iso_str or '')
    if not m:
        return 0
    return int(m.group(1) or 0) * 3600 + int(m.group(2) or 0) * 60 + int(m.group(3) or 0)

def _fetch_youtube_oembed(watch_url):
    """Fetch video title and author name via public keyless oEmbed endpoints."""
    endpoints = (
        ('https://www.youtube.com/oembed', {'url': watch_url, 'format': 'json'}),
        ('https://noembed.com/embed', {'url': watch_url}),
    )
    for endpoint, params in endpoints:
        try:
            oembed = requests.get(endpoint, params=params, timeout=4)
            if oembed.status_code == 200:
                odata = oembed.json()
                title = (odata.get('title') or '').strip()
                author = (odata.get('author_name') or '').strip()
                if title:
                    return title, author
        except Exception as e:
            logging.warning(f"oEmbed metadata fetch failed ({endpoint}): {e}")
    return '', ''

def _fetch_youtube_watch_info(watch_url):
    """Extract video duration (and backup title/channel) from public watch HTML without an API key."""
    try:
        resp = requests.get(watch_url, headers=_YT_WATCH_HEADERS, timeout=5)
        if resp.status_code != 200:
            return '', '', 0
        body = resp.text
        duration = 0
        sec_match = re.search(r'"lengthSeconds"\s*:\s*"(\d+)"', body)
        if sec_match:
            duration = int(sec_match.group(1))
        else:
            iso_match = re.search(r'itemprop="duration"[^>]*content="(PT[^"]+)"', body)
            if iso_match:
                duration = _parse_iso_duration(iso_match.group(1))

        title = ''
        title_match = re.search(r'<meta\s+name="title"\s+content="([^"]+)"', body)
        if title_match:
            from html import unescape
            title = unescape(title_match.group(1)).strip()

        channel = ''
        chan_match = re.search(r'"ownerChannelName"\s*:\s*"((?:[^"\\]|\\.)+)"', body)
        if chan_match:
            channel = json.loads(f'"{chan_match.group(1)}"').strip()

        return title, channel, duration
    except Exception as e:
        logging.warning(f"Watch page metadata fetch failed: {e}")
    return '', '', 0

def fetch_youtube_metadata(video_id):
    """Resolve YouTube video title, channel name, and duration in seconds without any API key."""
    if not video_id:
        return {'title': 'Video', 'channel': '', 'duration': 0}
    if video_id in _VIDEO_META_CACHE:
        return _VIDEO_META_CACHE[video_id]

    watch_url = f'https://www.youtube.com/watch?v={video_id}'
    title, channel = _fetch_youtube_oembed(watch_url)
    page_title, page_channel, duration = _fetch_youtube_watch_info(watch_url)

    resolved_title = title or page_title
    resolved_channel = channel or page_channel
    if not resolved_title:
        return {'title': 'Video Desconocido', 'channel': resolved_channel, 'duration': duration}

    meta = {
        'title': resolved_title,
        'channel': resolved_channel,
        'duration': duration,
    }
    _VIDEO_META_CACHE[video_id] = meta
    _TITLE_CACHE[video_id] = meta['title']
    return meta

# --- UTILIDADES DE VIDEO ---
def fetch_youtube_title(video_id):
    if not video_id:
        return "Video"
    if video_id in _TITLE_CACHE:
        return _TITLE_CACHE[video_id]
    return fetch_youtube_metadata(video_id)['title']

SUPPORTED_LANGS = ('en', 'es', 'fr', 'zh')

def _get_lang_code():
    lang = request.form.get('lang') or request.args.get('lang')
    if lang in SUPPORTED_LANGS:
        return lang
    ref = request.referrer or ''
    for code in SUPPORTED_LANGS:
        if ref.rstrip('/').endswith(f'/{code}'):
            return code
    return 'en'

def _get_redirect_target(lang):
    if lang in SUPPORTED_LANGS:
        ref = request.referrer or ''
        if ref.rstrip('/').endswith(f'/{lang}') or request.form.get('lang') or request.args.get('lang'):
            return f'/{lang}'
    return '/'

_AUTH_MESSAGES = {
    'en': {
        'db_unavailable': 'Database unavailable.',
        'login_ok': 'Logged in successfully.',
        'invalid_creds': 'Invalid username or password.',
        'user_not_found': 'User not found.',
        'exists': 'Email or username already exists.',
        'created': 'Account created successfully. You can now log in.',
        'logout_ok': 'Logged out successfully.'
    },
    'es': {
        'db_unavailable': 'Base de datos no disponible.',
        'login_ok': 'Sesión iniciada correctamente.',
        'invalid_creds': 'Usuario o contraseña incorrectos.',
        'user_not_found': 'Usuario no encontrado.',
        'exists': 'El correo o usuario ya existe.',
        'created': 'Cuenta creada correctamente. Ya puedes iniciar sesión.',
        'logout_ok': 'Sesión cerrada correctamente.'
    },
    'fr': {
        'db_unavailable': 'Base de données indisponible.',
        'login_ok': 'Connexion réussie.',
        'invalid_creds': 'Identifiant ou mot de passe incorrect.',
        'user_not_found': 'Utilisateur introuvable.',
        'exists': 'Cet e-mail ou nom d\'utilisateur existe déjà.',
        'created': 'Compte créé avec succès. Vous pouvez vous connecter.',
        'logout_ok': 'Déconnexion réussie.'
    },
    'zh': {
        'db_unavailable': '数据库暂不可用。',
        'login_ok': '登录成功。',
        'invalid_creds': '用户名或密码错误。',
        'user_not_found': '未找到该用户。',
        'exists': '邮箱或用户名已存在。',
        'created': '账号创建成功，现在可以登录了。',
        'logout_ok': '已退出登录。'
    }
}

# --- RUTAS DE LOGIN Y REGISTRO ---
@auth_bp.route('/login', methods=['POST'])
def login():
    lang = _get_lang_code()
    msgs = _AUTH_MESSAGES[lang]
    target = _get_redirect_target(lang)
    username = request.form['loginUsername']
    password = request.form['loginPassword']
    conn = get_db_connection()
    if not conn:
        flash(msgs['db_unavailable'], "danger")
        return redirect(target)
    cursor = conn.cursor()
    cursor.execute("SELECT password FROM users WHERE username = %s", (username,))
    result = cursor.fetchone()
    if result:
        stored_password = result[0]
        if check_password_hash(stored_password, password) or stored_password == password:
            if stored_password == password:
                hashed = generate_password_hash(password)
                cursor.execute("UPDATE users SET password = %s WHERE username = %s", (hashed, username))
                conn.commit()
            session['user'] = username
            flash(msgs['login_ok'], "success")
        else:
            flash(msgs['invalid_creds'], "danger")
    else:
        flash(msgs['user_not_found'], "danger")
    conn.close()
    return redirect(target)

@auth_bp.route('/create_account', methods=['POST'])
def create_account():
    lang = _get_lang_code()
    msgs = _AUTH_MESSAGES[lang]
    target = _get_redirect_target(lang)
    email = request.form['accountEmail']
    username = request.form['accountUsername']
    password = request.form['accountPassword']
    conn = get_db_connection()
    if not conn:
        flash(msgs['db_unavailable'], "danger")
        return redirect(target)
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM users WHERE email = %s OR username = %s", (email, username))
    if cursor.fetchone():
        flash(msgs['exists'], "danger")
    else:
        hashed_password = generate_password_hash(password)
        cursor.execute("INSERT INTO users (email, username, password) VALUES (%s, %s, %s)",
                       (email, username, hashed_password))
        conn.commit()
        flash(msgs['created'], "success")
    conn.close()
    return redirect(target)

@auth_bp.route('/leaderboard', methods=['GET'])
def leaderboard():
    conn = get_db_connection()
    if not conn: return jsonify({'error': 'DB Error'}), 500
    cursor = conn.cursor()
    try:
        cursor.execute("SELECT username, youtube_link, correct_count, total_transcripts FROM leaderboard ORDER BY correct_count DESC")
        data = cursor.fetchall()
        unique_records = {}
        for row in data:
            key = (row[0], row[1])
            if key not in unique_records or row[2] > unique_records[key]['correct_count']:
                unique_records[key] = {'username': row[0], 'youtube_link': row[1], 'correct_count': row[2], 'total_transcripts': row[3]}
        filtered_list = list(unique_records.values())
        for entry in filtered_list:
            v_id = get_video_id_from_url(entry['youtube_link'])
            entry['video_title'] = fetch_youtube_title(v_id) if v_id else "Video"
        filtered_list.sort(key=lambda x: (-x['correct_count'], x['total_transcripts']))
        return jsonify(filtered_list)
    finally:
        conn.close()

@auth_bp.route('/logout')
def logout():
    lang = _get_lang_code()
    target = _get_redirect_target(lang)
    session.pop('user', None)
    flash(_AUTH_MESSAGES[lang]['logout_ok'], "success")
    return redirect(target)

@auth_bp.route('/submit_score', methods=['POST'])
def submit_score():
    if 'user' not in session: return jsonify({'error': 'Login required'}), 403
    data = request.get_json()
    conn = get_db_connection()
    cursor = conn.cursor()
    try:
        cursor.execute("INSERT INTO leaderboard (username, youtube_link, correct_count, total_transcripts) VALUES (%s, %s, %s, %s)",
                       (session['user'], data.get('youtubeLink'), data.get('correctCount'), data.get('totalTranscripts')))
        conn.commit()
        return jsonify({'success': 'Score submitted'})
    except Exception as e:
        return jsonify({'error': str(e)}), 500
    finally:
        conn.close()

@auth_bp.route('/check_login', methods=['GET'])
def check_login():
    return jsonify({'logged_in': 'user' in session, 'username': session.get('user')})

# --- LÓGICA DE TRANSCRIPCIONES (CC + MERGER + LRCLIB + AI AUDIO WHISPER) ---
LANGUAGE_VARIANTS = {
    'es': ['es', 'es-419', 'es-MX', 'es-ES', 'es-CO'],
    'fr': ['fr', 'fr-CA', 'fr-FR'],
    'en': ['en', 'en-GB', 'en-US', 'en-AU', 'en-CA'],
    'zh': ['zh-Hans', 'zh-CN', 'zh', 'zh-SG', 'zh-Hant', 'zh-TW', 'zh-HK']
}

_WHISPER_LOCK = threading.Lock()
_WHISPER_MODEL = None

def _get_cached_transcript(video_id, lang):
    endpoint_base, token = _get_turso_config()
    if endpoint_base and token:
        try:
            _ensure_turso_schema()
            res = _turso_pipeline([(
                'SELECT items_json, source FROM transcript_cache WHERE video_id = ? AND lang = ?',
                (video_id, lang)
            )])
            if res and res[0]:
                row = res[0][0]
                return json.loads(row[0]), row[1]
        except Exception as e:
            logging.warning(f"Turso cache read error: {e}")

    for db_path in dict.fromkeys((CACHE_DB_PATH, BUNDLED_CACHE_DB_PATH)):
        if not os.path.exists(db_path):
            continue
        try:
            conn = sqlite3.connect(f'file:{db_path}?mode=ro', uri=True)
            row = conn.execute(
                "SELECT items_json, source FROM transcript_cache WHERE video_id = ? AND lang = ?",
                (video_id, lang)
            ).fetchone()
            conn.close()
            if row:
                return json.loads(row[0]), row[1]
        except Exception as e:
            logging.warning(f"Cache read error ({db_path}): {e}")
    return None, None

def _save_cached_transcript(video_id, lang, source, items):
    items_json = json.dumps(items, ensure_ascii=False)
    endpoint_base, token = _get_turso_config()
    if endpoint_base and token:
        try:
            _ensure_turso_schema()
            _turso_pipeline([(
                'INSERT OR REPLACE INTO transcript_cache (video_id, lang, source, items_json) VALUES (?, ?, ?, ?)',
                (video_id, lang, source, items_json)
            )])
            return
        except Exception as e:
            logging.warning(f"Turso cache write error: {e}")

    try:
        conn = sqlite3.connect(CACHE_DB_PATH)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS transcript_cache (
                video_id TEXT NOT NULL,
                lang TEXT NOT NULL,
                source TEXT NOT NULL,
                items_json TEXT NOT NULL,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (video_id, lang)
            )
        """)
        conn.execute(
            "INSERT OR REPLACE INTO transcript_cache (video_id, lang, source, items_json) VALUES (?, ?, ?, ?)",
            (video_id, lang, source, items_json)
        )
        conn.commit()
        conn.close()
    except Exception as e:
        logging.warning(f"Cache write error: {e}")

_SOUND_CUE_RE = re.compile(
    r'\[[^\]]*(?:music|música|musique|applause|laughter|risas|cheering|singing|♪|🎵|🎶|音乐|掌声|笑声)[^\]]*\]'
    r'|\([^\)]*(?:music|música|musique|applause|laughter|risas|cheering|singing|wind|♪|🎵|🎶|音乐|掌声)[^\)]*\)',
    re.IGNORECASE
)
_CJK_CHAR_RE = re.compile(r'[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]')
_TERMINAL_PUNCT_RE = re.compile(r'[.!?。！？…]$')

def clean_subtitle_text(text):
    cleaned = re.sub(r'<[^>]+>', ' ', text or '')
    cleaned = re.sub(r'^\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?:\s*', '', cleaned)
    cleaned = re.sub(r'[\r\n]+', ' ', cleaned)
    cleaned = _SOUND_CUE_RE.sub(' ', cleaned)
    cleaned = re.sub(r'[♪🎵🎶]+', ' ', cleaned)
    return re.sub(r'\s+', ' ', cleaned).strip()

def _trim_rolling_overlap(prev_text, next_text, overlap_time):
    p = prev_text.strip()
    n = next_text.strip()
    if not p or not n:
        return n
    if n.lower() == p.lower():
        return ''
    if overlap_time and n.lower().startswith(p.lower()):
        trimmed = n[len(p):].strip()
        return trimmed
    # Word-level rolling overlap (common in YouTube 2-line ASR captions)
    pw = p.split()
    nw = n.split()
    if len(pw) >= 2 and len(nw) >= 2:
        max_k = min(len(pw), len(nw), 6)
        for k in range(max_k, 1, -1):
            if [w.lower() for w in pw[-k:]] == [w.lower() for w in nw[:k]]:
                return ' '.join(nw[k:]).strip()
    # CJK rolling character overlap (>= 4 chars)
    if _CJK_CHAR_RE.search(p) and _CJK_CHAR_RE.search(n):
        max_k = min(len(p), len(n), 14)
        for k in range(max_k, 3, -1):
            if p[-k:] == n[:k]:
                return n[k:].strip()
    return n

def _join_texts(a, b):
    if _CJK_CHAR_RE.search(a[-1:] or '') and _CJK_CHAR_RE.search(b[:1] or ''):
        return f"{a}{b}"
    return f"{a} {b}".strip()

def normalize_and_merge_segments(raw_items, lang='en'):
    """Clean sound cues, deduplicate rolling YouTube ASR overlaps, and merge word-by-word fragments into complete sentences."""
    cleaned_list = []
    for raw in raw_items:
        txt = clean_subtitle_text(raw.get('text', ''))
        if not txt:
            continue
        start = float(raw.get('start', 0) or 0)
        dur = float(raw.get('duration', 2.5) or 2.5)
        if cleaned_list:
            prev = cleaned_list[-1]
            prev_end = prev['start'] + prev['duration']
            txt = _trim_rolling_overlap(prev['text'], txt, start < prev_end + 0.15)
            if not txt:
                prev['duration'] = max(prev['duration'], (start + dur) - prev['start'])
                continue
        cleaned_list.append({'text': txt, 'start': start, 'duration': dur})

    if not cleaned_list:
        return []

    is_cjk_lang = lang == 'zh'
    merged = []
    buf = dict(cleaned_list[0])

    def _is_fragment(seg):
        t = seg['text']
        d = seg['duration']
        cjk_n = len(_CJK_CHAR_RE.findall(t))
        if is_cjk_lang or cjk_n >= 2:
            return d < 1.35 or cjk_n <= 4
        return d < 1.35 or len(t.split()) <= 2

    for nxt in cleaned_list[1:]:
        buf_end = buf['start'] + buf['duration']
        gap = max(0.0, nxt['start'] - buf_end)
        combined_text = _join_texts(buf['text'], nxt['text'])
        combined_end = max(buf_end, nxt['start'] + nxt['duration'])
        combined_dur = combined_end - buf['start']

        cjk_count = len(_CJK_CHAR_RE.findall(combined_text))
        too_long = (cjk_count > 28) if (is_cjk_lang or cjk_count > 4) else (len(combined_text) > 74)
        ended_sentence = bool(_TERMINAL_PUNCT_RE.search(buf['text'].strip()))

        should_merge = (
            not ended_sentence
            and not too_long
            and gap <= 0.75
            and combined_dur <= 6.8
            and (
                _is_fragment(buf)
                or (_is_fragment(nxt) and gap <= 0.4)
                or (len(buf['text']) < 24 and gap <= 0.35 and not _CJK_CHAR_RE.search(buf['text']))
            )
        )
        if should_merge:
            buf['text'] = combined_text
            buf['duration'] = combined_dur
        else:
            merged.append({
                'text': buf['text'],
                'start': round(buf['start'], 2),
                'duration': round(max(buf['duration'], 0.8), 2)
            })
            buf = dict(nxt)

    merged.append({
        'text': buf['text'],
        'start': round(buf['start'], 2),
        'duration': round(max(buf['duration'], 0.8), 2)
    })
    return merged

def _parse_lrc(synced_lyrics, total_duration=0):
    tag_re = re.compile(r'^\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$')
    raw_lines = []
    for line in (synced_lyrics or '').splitlines():
        m = tag_re.match(line.strip())
        if not m:
            continue
        sec = int(m.group(1)) * 60 + float(m.group(2))
        text = clean_subtitle_text(m.group(3))
        if not text:
            continue
        if re.match(r'^(?:作词|作曲|编曲|制作|詞|曲|編曲|Lyricist|Composer)\s*[:：]', text, re.IGNORECASE):
            continue
        raw_lines.append({'start': round(sec, 2), 'text': text})

    items = []
    for idx, row in enumerate(raw_lines):
        if idx + 1 < len(raw_lines):
            dur = max(1.2, round(raw_lines[idx + 1]['start'] - row['start'], 2))
        else:
            tail = (total_duration - row['start']) if total_duration > row['start'] else 4.5
            dur = max(1.5, min(6.0, round(tail, 2)))
        items.append({'start': row['start'], 'duration': dur, 'text': row['text']})
    return items

_TITLE_NOISE_RE = re.compile(
    r'\(.*?\)|\[.*?\]|Official\s+Music\s+Video|Music\s+Video|Official\s+Video|Official\s+Audio|'
    r'Official|MV|HD|4K|Lyrics?|字幕版?|完整版?|高畫質|動態歌詞|純享版|官方版?',
    flags=re.I,
)

def _tokens_norm(s):
    """Extract normalized lowercase alphanumeric and Simplified CJK tokens for matching."""
    raw = (s or '').lower()
    toks = set()
    for text in (raw, zhconv.convert(raw, 'zh-cn')):
        toks.update(re.findall(r'[\u4e00-\u9fff]+|[a-z0-9]+', text))
    return toks

def _build_lrclib_queries(title, clean_title):
    """Generate ordered LRCLIB search parameter dicts from dash-split and CJK-bracketed titles."""
    queries = []
    if re.search(r'\s[-–—]\s', clean_title):
        parts = re.split(r'\s[-–—]\s', clean_title, maxsplit=1)
        queries.append({'track_name': parts[1].strip(), 'artist_name': parts[0].strip()})
        queries.append({'track_name': parts[0].strip(), 'artist_name': parts[1].strip()})

    bracket_tracks = [
        re.sub(r'\s+', ' ', _TITLE_NOISE_RE.sub(' ', raw_b)).strip()
        for raw_b in re.findall(r'[【《「]([^】》」]+)[】》」]', title)
    ]
    bracket_tracks = [b for b in bracket_tracks if b]
    if bracket_tracks:
        outside = re.sub(r'[【《「][^】》」]*[】》」]', ' ', title)
        outside_clean = re.sub(r'\s+', ' ', _TITLE_NOISE_RE.sub(' ', outside)).strip()
        for track_q in bracket_tracks:
            if outside_clean:
                queries.append({'track_name': track_q, 'artist_name': outside_clean})
                cjk_artist = re.findall(r'[\u4e00-\u9fff]{2,}', outside_clean)
                if cjk_artist and cjk_artist[0] != outside_clean:
                    queries.append({'track_name': track_q, 'artist_name': cjk_artist[0]})
            queries.append({'track_name': track_q})

    if clean_title:
        queries.append({'q': clean_title})
    return queries

def fetch_lrclib_transcript(video_id, target_lang):
    """Fetch synced song lyrics from LRCLIB matching normalized title, channel, and duration."""
    meta = fetch_youtube_metadata(video_id)
    title = meta.get('title', '')
    channel = meta.get('channel', '')
    vid_dur = meta.get('duration', 0) or 0
    if not title or title == 'Video Desconocido' or vid_dur > 600:
        return [], None

    unbracketed = re.sub(r'[【】《》「」]', ' ', title)
    clean_title = re.sub(r'\s+', ' ', _TITLE_NOISE_RE.sub(' ', unbracketed)).strip()
    queries = _build_lrclib_queries(title, clean_title)

    title_lower = title.lower()
    title_cn = zhconv.convert(title_lower, 'zh-cn')
    title_toks = _tokens_norm(clean_title + ' ' + channel)
    is_cover_or_bilingual = any(k in title_lower for k in ('cover', 'chinese/english', 'eng/chn', 'english version', 'remix'))
    short_fallback = None

    try:
        for params in queries:
            resp = requests.get('https://lrclib.net/api/search', params=params, timeout=5)
            if not resp.ok:
                continue
            hits = resp.json()
            if not isinstance(hits, list):
                continue
            for item in hits:
                synced = item.get('syncedLyrics')
                lrc_dur = float(item.get('duration') or 0)
                if not synced or not lrc_dur:
                    continue
                if lrc_dur > 600 or (vid_dur > 0 and abs(vid_dur - lrc_dur) > 10):
                    continue
                artist_l = (item.get('artistName') or '').lower()
                track_l = (item.get('trackName') or '').lower()
                artist_cn = zhconv.convert(artist_l, 'zh-cn')
                track_cn = zhconv.convert(track_l, 'zh-cn')
                artist_ok = (artist_l and (artist_l in title_lower or artist_cn in title_cn)) or bool(_tokens_norm(artist_l) & title_toks)
                track_ok = (track_l and (track_l in title_lower or track_cn in title_cn)) or bool(_tokens_norm(track_l) & title_toks)
                if is_cover_or_bilingual and artist_l and artist_l not in title_lower:
                    continue
                if artist_ok and track_ok:
                    parsed = _parse_lrc(synced, lrc_dur)
                    if target_lang == 'zh' and not any(_CJK_CHAR_RE.search(x['text']) for x in parsed):
                        continue
                    if parsed:
                        if vid_dur > 0 or lrc_dur >= 90:
                            return parsed, 'Lyrics'
                        if short_fallback is None:
                            short_fallback = parsed
        if short_fallback:
            return short_fallback, 'Lyrics'
    except Exception as e:
        logging.warning(f"LRCLIB lookup failed: {e}")
    return [], None

def _get_whisper_model():
    global _WHISPER_MODEL
    if _WHISPER_MODEL is None:
        from faster_whisper import WhisperModel
        _WHISPER_MODEL = WhisperModel('base', device='cpu', compute_type='int8', cpu_threads=8)
    return _WHISPER_MODEL

def _decode_audio_av(path, target_rate=16000):
    import av
    import numpy as np
    resampler = av.AudioResampler(format='flt', layout='mono', rate=target_rate)
    chunks = []
    with av.open(path, mode='r') as container:
        audio_streams = container.streams.audio
        if not audio_streams:
            return np.zeros(0, dtype=np.float32)
        for frame in container.decode(audio_streams[0]):
            for out_frame in resampler.resample(frame):
                chunks.append(out_frame.to_ndarray().reshape(-1))
        for out_frame in resampler.resample(None):
            chunks.append(out_frame.to_ndarray().reshape(-1))
    return np.concatenate(chunks).astype(np.float32) if chunks else np.zeros(0, dtype=np.float32)

def _split_long_whisper_segment(start, end, text):
    """Split overly long multi-sentence Whisper blocks at terminal punctuation."""
    dur = max(0.8, end - start)
    parts = [p.strip() for p in re.split(r'(?<=[.!?。！？])\s*', text) if p.strip()]
    if len(parts) <= 1 or dur <= 7.0:
        return [{'start': round(start, 2), 'duration': round(dur, 2), 'text': text}]
    total_chars = sum(len(p) for p in parts) or 1
    out = []
    cur = start
    for p in parts:
        p_dur = max(1.0, dur * (len(p) / total_chars))
        out.append({'start': round(cur, 2), 'duration': round(p_dur, 2), 'text': p})
        cur += p_dur
    return out

def extract_whisper_transcript(video_id, target_lang):
    meta = fetch_youtube_metadata(video_id)
    dur = meta.get('duration', 0) or 0
    if dur > 900:  # Cap long multi-hour videos cleanly at 15 min
        return [], None
    title_l = (meta.get('title') or '').lower()
    is_bilingual = any(k in title_l for k in ('chinese/english', 'eng/chn', 'bilingual', '中英'))
    prompts = {
        'zh': '以下是普通话歌曲或对话，请用完整句子和标点符号断句。',
        'es': 'Transcripción en español por oraciones completas con puntuación.',
        'fr': 'Transcription en français par phrases complètes avec ponctuation.',
        'en': 'Transcribe complete English sentences with punctuation.'
    }
    try:
        import yt_dlp
        with tempfile.TemporaryDirectory() as td:
            outtmpl = os.path.join(td, '%(id)s.%(ext)s')
            ydl_opts = {
                'format': 'worstaudio[ext=m4a]/bestaudio[ext=m4a]/bestaudio',
                'outtmpl': outtmpl,
                'quiet': True,
                'no_warnings': True,
            }
            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                info = ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=True)
                fname = ydl.prepare_filename(info)
            audio = _decode_audio_av(fname)
            if audio.size == 0:
                return [], None
            with _WHISPER_LOCK:
                model = _get_whisper_model()
                # vad_filter=False keeps singing vocals over instrumental tracks intact
                transcribe_kw = {
                    'beam_size': 1,
                    'vad_filter': False,
                    'condition_on_previous_text': False,
                }
                if not is_bilingual and target_lang in ('zh', 'es', 'fr', 'en'):
                    transcribe_kw['language'] = target_lang
                    transcribe_kw['initial_prompt'] = prompts[target_lang]
                segs, _ = model.transcribe(audio, **transcribe_kw)
                items = []
                for s in segs:
                    if getattr(s, 'no_speech_prob', 0) > 0.72:
                        continue
                    if getattr(s, 'compression_ratio', 0) > 2.4:
                        continue
                    txt = clean_subtitle_text(s.text)
                    if not txt:
                        continue
                    items.extend(_split_long_whisper_segment(float(s.start), float(s.end), txt))
                return items, 'AI Audio' if items else None
    except Exception as e:
        logging.error(f"Whisper audio extraction error on {video_id}: {e}")
    return [], None

def get_transcript(video_id, language_code='es-419'):
    lang_family = language_code.split('-')[0]
    logging.info(f"Buscando subtítulos para {video_id} ({lang_family})...")
    err_kind = 'not_found'

    # Check persistent cache (Turso / SQLite) first so cached songs & AI transcripts load instantly
    cached, cached_src = _get_cached_transcript(video_id, lang_family)
    if cached:
        logging.info(f"Loaded cached {cached_src} transcript for {video_id} ({lang_family})")
        return cached, cached_src, None

    # Tier 1: YouTube CC / Subtitles (+ word-by-word sentence merger)
    try:
        api = YouTubeTranscriptApi()
        transcript_list = api.list(video_id)
        variants = LANGUAGE_VARIANTS.get(lang_family, [language_code])

        transcript = None
        for code in variants:
            try:
                transcript = transcript_list.find_transcript([code])
                break
            except Exception:
                continue

        if not transcript:
            candidates = sorted(
                (t for t in transcript_list if t.is_translatable),
                key=lambda t: (t.is_generated, 0 if t.language_code.startswith('en') else 1)
            )
            for src in candidates:
                avail_codes = {tl.language_code for tl in src.translation_languages}
                target_code = next((c for c in variants if c in avail_codes), None)
                if target_code:
                    transcript = src.translate(target_code)
                    break

        if transcript:
            raw = transcript.fetch().to_raw_data()
            merged = normalize_and_merge_segments(raw, lang_family)
            if merged:
                _save_cached_transcript(video_id, lang_family, 'CC', merged)
                return merged, 'CC', None
    except (IpBlocked, RequestBlocked) as e:
        logging.warning(f"Rate limit / IP blocked on YouTube CC: {e}")
        err_kind = 'rate_limited'
    except TranscriptsDisabled as e:
        logging.info(f"Transcripts disabled on YouTube for {video_id}: {e}")
        err_kind = 'disabled'
    except Exception as e:
        logging.warning(f"YouTube CC lookup fallback ({video_id}): {e}")
        err_kind = 'not_found'

    # Tier 2: Synced Lyrics (LRCLIB) when duration & artist match
    lrc_items, lrc_src = fetch_lrclib_transcript(video_id, lang_family)
    if lrc_items:
        merged_lrc = normalize_and_merge_segments(lrc_items, lang_family)
        if merged_lrc:
            _save_cached_transcript(video_id, lang_family, lrc_src, merged_lrc)
            return merged_lrc, lrc_src, None

    # Tier 3: Fast local AI Audio transcription (yt-dlp + faster-whisper when installed locally)
    whisper_items, whisper_src = extract_whisper_transcript(video_id, lang_family)
    if whisper_items:
        merged_ai = normalize_and_merge_segments(whisper_items, lang_family)
        if merged_ai:
            _save_cached_transcript(video_id, lang_family, whisper_src, merged_ai)
            return merged_ai, whisper_src, None

    return [], None, err_kind

def get_video_id_from_url(url):
    if not url:
        return None
    if "youtu.be/" in url:
        return url.split("youtu.be/")[1].split("?")[0].split("&")[0][:11]
    if "youtube.com/shorts/" in url:
        return url.split("youtube.com/shorts/")[1].split("?")[0].split("&")[0][:11]
    match = re.search(r'(?:v=|embed/)([a-zA-Z0-9_-]{11})', url)
    return match.group(1) if match else None

# --- RUTAS FRONTEND ---
app.register_blueprint(auth_bp)

def _get_zh_script():
    script = request.form.get('script') or request.args.get('script')
    return 'hant' if script == 'hant' else 'hans'

def to_pinyin_line(text):
    if not text:
        return ''
    simplified = zhconv.convert(text, 'zh-cn')
    tokens = lazy_pinyin(simplified, style=Style.TONE, errors='default')
    joined = re.sub(r'\s+', ' ', ' '.join(tokens)).strip()
    return re.sub(r'\s+([，。！？；：、,.!?;:])', r'\1', joined)

def _build_transcript_entries(raw_data, video_id, lang, zh_script):
    """Format normalized transcript segments for template rendering."""
    final_list = []
    for raw_item in raw_data:
        txt = raw_item.get('text', '').strip()
        if not txt:
            continue
        entry = {
            'start': raw_item.get('start', 0),
            'duration': raw_item.get('duration', 3),
            'video_url': f"https://www.youtube.com/embed/{video_id}?start={int(raw_item.get('start', 0))}",
            'text': txt
        }
        if lang == 'zh':
            entry['text_hans'] = zhconv.convert(txt, 'zh-cn')
            entry['text_hant'] = zhconv.convert(txt, 'zh-tw')
            entry['text'] = entry['text_hant'] if zh_script == 'hant' else entry['text_hans']
            entry['pinyin'] = to_pinyin_line(entry['text_hans'])
        final_list.append(entry)
    return final_list

CHROME_EXTENSION_GUIDE_URL = "https://github.com/1Mejor2345/newMeowLang/tree/main/chrome-extension"
CHROME_WEB_STORE_URL = ""

CURATED_PICKS = {
    'en': [
        {'id': 'arj7oStGLkU', 'title': 'Inside the Mind of a Master Procrastinator', 'channel': 'TED', 'views': '62M+ views'},
        {'id': 'eIho2S0ZahI', 'title': 'How to Speak So That People Want to Listen', 'channel': 'TED', 'views': '52M+ views'},
        {'id': 'zQGOcOUBi6s', 'title': 'The Immune System Explained', 'channel': 'Kurzgesagt', 'views': '54M+ views'},
        {'id': 'arJLy3hX1E8', 'title': 'The Psychology of Narcissism', 'channel': 'TED-Ed', 'views': '16M+ views'},
        {'id': 'X1L1Hd3xfrU', 'title': 'How Reading Changes Your Brain', 'channel': 'BBC World Service', 'views': '6.9M+ views'},
    ],
    'es': [
        {'id': '_IugzPwpsyY', 'title': 'Por qué algunas personas superan el trauma', 'channel': 'Aprendemos Juntos', 'views': '26M+ vistas'},
        {'id': 'TjqrualxgkI', 'title': 'Por qué tus emociones afectan a tu cuerpo', 'channel': 'Aprendemos Juntos', 'views': '26M+ vistas'},
        {'id': 'FJNcyvjV304', 'title': 'Conflicto entre israelíes y palestinos', 'channel': 'BBC News Mundo', 'views': '19M+ vistas'},
        {'id': 's7OfMG7ccPE', 'title': '¿Qué pasa en tu cerebro al aprender idiomas?', 'channel': 'CuriosaMente', 'views': '4.8M+ vistas'},
        {'id': 'JwghZEmvmb8', 'title': 'Cómo cambia tu cerebro al hablar idiomas', 'channel': 'BBC News Mundo', 'views': '4.2M+ vistas'},
    ],
    'fr': [
        {'id': 'aXvB_SJlsu8', 'title': 'Histoire géopolitique sur cartes (750 av. J.-C.)', 'channel': 'Histoire Géo', 'views': '6.2M+ vues'},
        {'id': 'RVB3PBPxMWg', 'title': 'Mieux apprendre & étudier (neurosciences)', 'channel': 'ScienceEtonnante', 'views': '2.5M+ vues'},
        {'id': 'vo51V7kG6Xc', 'title': 'Histoire moderne du pétrole sur cartes', 'channel': 'Histoire Géo', 'views': '2.5M+ vues'},
        {'id': '1nbrg-KVSAQ', 'title': 'Le Maroc des rois : quel avenir ?', 'channel': 'ARTE · Dessous des Cartes', 'views': '1.7M+ vues'},
        {'id': 'EsrDF98FsUk', 'title': '4 tests psychologiques indispensables', 'channel': 'Fouloscopie', 'views': '1.7M+ vues'},
    ],
    'zh': [
        {'id': 'uiJ4zibW8_M', 'title': '需要重新認識的「情緒反應」', 'channel': 'TEDxTaipei', 'views': '3.0M+ 次觀看'},
        {'id': 'IltoID66BV0', 'title': '一小時略懂量子力學', 'channel': 'PanSci 泛科學', 'views': '2.5M+ 次觀看'},
        {'id': 'snZ811wvjjw', 'title': '如何不讓人生留下遺憾？', 'channel': 'TEDxTaipei', 'views': '1.9M+ 次觀看'},
        {'id': 'TQ2C6Tkdr6o', 'title': '為何台灣稱霸半導體產業？', 'channel': 'PanSci 泛科學', 'views': '1.8M+ 次觀看'},
        {'id': 'CbBckLRun50', 'title': '破解各種睡眠迷思（哇賽心理學）', 'channel': '志祺七七', 'views': '心理學精選'},
    ],
}

def _render_lang_page(lang, zh_script, **kwargs):
    """Render a language page with curated creator recommendations and extension links attached."""
    ctx = {
        'transcript': [],
        'transcript_source': None,
        'video_id': None,
        'current_index': 0,
        'lang': lang,
        'zh_script': zh_script,
        'logged_in_user': session.get('user'),
        'transcript_error': None,
        'curated_picks': CURATED_PICKS.get(lang, CURATED_PICKS['en']),
        'chrome_store_url': CHROME_WEB_STORE_URL,
        'chrome_guide_url': CHROME_EXTENSION_GUIDE_URL,
    }
    ctx.update(kwargs)
    return render_template(f'index-{lang}.html', **ctx)

def _render_video_page(lang, video_id, zh_script):
    """Render the practice studio for a YouTube video ID or show a localized error."""
    raw_data, source_tag, err_kind = get_transcript(video_id, lang)
    if raw_data:
        final_list = _build_transcript_entries(raw_data, video_id, lang, zh_script)
        if final_list:
            return _render_lang_page(
                lang,
                zh_script,
                transcript=final_list,
                transcript_source=source_tag,
                video_id=video_id,
            )
    error_by_kind = {
        'rate_limited': {
            'en': 'YouTube temporarily blocked captions from this server IP and no synced lyrics fallback was found for this video. Try another video or song.',
            'es': 'YouTube bloqueó temporalmente los subtítulos desde la IP del servidor y este video no tuvo letras sincronizadas de respaldo. Prueba otra canción o video.',
            'fr': 'YouTube a temporairement bloqué les sous-titres depuis l\'IP du serveur et aucune parole synchronisée n\'a été trouvée. Essayez une autre vidéo ou chanson.',
            'zh': 'YouTube 暂时限制了服务器 IP 的字幕请求，且该视频未找到同步歌词备份，请尝试其他歌曲或视频。'
        },
        'disabled': {
            'en': 'No subtitles or speech could be extracted for this video. Try another captioned video or music track.',
            'es': 'No se encontraron subtítulos ni voz clara en este video. Prueba con otro video o canción.',
            'fr': 'Aucun sous-titre ni dialogue exploitable trouvé pour cette vidéo.',
            'zh': '未能提取到该视频的字幕或清晰人声，请换一个视频或歌曲重试。'
        },
        'not_found': {
            'en': 'No transcript is available for this video. Try another captioned YouTube video.',
            'es': 'No hay transcripción disponible para este video. Prueba con otro video de YouTube.',
            'fr': 'Aucune transcription disponible pour cette vidéo. Essayez une autre vidéo YouTube.',
            'zh': '该视频暂无可用字幕，请尝试其他 YouTube 视频。'
        }
    }
    msg = error_by_kind.get(err_kind or 'not_found', error_by_kind['not_found'])[lang]
    return _render_lang_page(lang, zh_script, transcript_error=msg)

def _extract_video_id_param(raw_value):
    raw = (raw_value or '').strip()
    if re.fullmatch(r'[a-zA-Z0-9_-]{11}', raw):
        return raw
    return get_video_id_from_url(raw)

def _cors_json(payload, status=200):
    resp = jsonify(payload)
    resp.status_code = status
    resp.headers['Access-Control-Allow-Origin'] = '*'
    resp.headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS'
    resp.headers['Access-Control-Allow-Headers'] = 'Content-Type'
    return resp

@app.route('/api/extension/import', methods=['POST', 'OPTIONS'])
def import_extension_transcript():
    """Accept browser-extracted YouTube captions from the Chrome extension, cache in DB, and return the play URL."""
    if request.method == 'OPTIONS':
        return _cors_json({'ok': True}, 204)

    data = request.get_json(silent=True) or {}
    video_id = _extract_video_id_param(data.get('video_id') or data.get('video_url'))
    lang = (data.get('lang') or 'en').split('-')[0].strip().lower()
    if not video_id:
        return _cors_json({'ok': False, 'error': 'Invalid video_id'}, 400)
    if lang not in SUPPORTED_LANGS:
        return _cors_json({'ok': False, 'error': 'Unsupported language'}, 400)

    raw_items = data.get('items')
    if not isinstance(raw_items, list) or not raw_items:
        return _cors_json({'ok': False, 'error': 'No transcript lines provided'}, 400)

    sanitized = []
    for item in raw_items[:4000]:
        if not isinstance(item, dict):
            continue
        txt = str(item.get('text', '') or '').strip()
        if not txt:
            continue
        try:
            start = max(0.0, float(item.get('start', 0) or 0))
            duration = max(0.2, min(60.0, float(item.get('duration', 2.5) or 2.5)))
        except (TypeError, ValueError):
            continue
        sanitized.append({'text': txt, 'start': start, 'duration': duration})

    merged = normalize_and_merge_segments(sanitized, lang)
    if not merged:
        return _cors_json({'ok': False, 'error': 'No usable captions found'}, 400)

    _save_cached_transcript(video_id, lang, 'CC', merged)
    zh_script = 'hant' if data.get('script') == 'hant' else 'hans'
    play_url = f"/{lang}?video={video_id}" + (f"&script={zh_script}" if lang == 'zh' and zh_script == 'hant' else "")
    return _cors_json({'ok': True, 'video_id': video_id, 'lang': lang, 'count': len(merged), 'play_url': play_url})

@app.route('/')
def index():
    return language_index('en')

@app.route('/<lang>')
def language_index(lang):
    if lang not in SUPPORTED_LANGS:
        lang = 'en'
    zh_script = _get_zh_script()
    video_id = _extract_video_id_param(request.args.get('video'))
    if video_id:
        return _render_video_page(lang, video_id, zh_script)
    return _render_lang_page(lang, zh_script)

@app.route('/transcript/<lang>', methods=['POST'])
def transcript(lang):
    if lang not in SUPPORTED_LANGS:
        lang = 'en'
    zh_script = _get_zh_script()
    video_id = _extract_video_id_param(request.form.get('video_url', ''))
    if video_id:
        return _render_video_page(lang, video_id, zh_script)
    invalid_messages = {
        'en': 'Please enter a valid YouTube link.',
        'es': 'Por favor ingresa un enlace de YouTube válido.',
        'fr': 'Veuillez entrer un lien YouTube valide.',
        'zh': '请输入有效的 YouTube 视频链接。'
    }
    return _render_lang_page(lang, zh_script, transcript_error=invalid_messages[lang]), 400

@app.route('/download/chrome-extension.zip')
def download_chrome_extension():
    """Serve the ready-to-load MeowLang Chrome extension archive directly from static/downloads."""
    dl_dir = os.path.join(app.static_folder, 'downloads')
    return send_from_directory(dl_dir, 'meowlang-chrome-extension.zip', as_attachment=True)

@app.route('/privacy')
def privacy_policy():
    """Serve a live privacy policy page for the MeowLang web app and Chrome Web Store listing."""
    html = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Privacy Policy | Meow Lang</title>
  <link rel="stylesheet" href="/static/styles.css">
</head>
<body>
  <main class="page-main" style="max-inline-size: 760px;">
    <article class="panel-card">
      <h1 class="section-heading">Privacy Policy — MeowLang Chrome Extension &amp; Web App</h1>
      <p class="lead-note">Last updated: December 3, 2026</p>
      <h2 class="sub-heading">What Data Is Processed</h2>
      <p>When you explicitly click <strong>Practicar en MeowLang</strong> inside the Chrome extension on a YouTube video tab, the extension reads the active YouTube video ID and available caption lines from that page and sends them to the MeowLang server so your practice studio can open with synced lines.</p>
      <h2 class="sub-heading">Local Storage</h2>
      <p>The extension stores your chosen practice language, Chinese character script preference, and destination server setting locally inside your browser using <code>chrome.storage.local</code>.</p>
      <h2 class="sub-heading">Data Sharing &amp; Tracking</h2>
      <p>We do not sell personal data, track browsing history across websites, serve ads, or share user data with third parties. Captions imported via the extension are cached only to power the MeowLang practice player.</p>
      <h2 class="sub-heading">Contact</h2>
      <p>Questions: <a href="mailto:joseluispaladinessanchez@gmail.com">joseluispaladinessanchez@gmail.com</a> &middot; <a href="/">Back to MeowLang</a></p>
    </article>
  </main>
</body>
</html>"""
    return Response(html, mimetype='text/html')

@app.route('/favicon.ico')
def favicon():
    return send_from_directory(os.path.join(app.static_folder, 'resources'), 'idle.ico')

@app.route('/health')
def health_check():
    endpoint_base, token = _get_turso_config()
    return jsonify({
        'ok': True,
        'platform': 'vercel' if _is_vercel() else 'local',
        'db_backend': 'turso' if (endpoint_base and token) else 'sqlite'
    })

@app.route('/sitemap.xml')
def sitemap():
    today = datetime.datetime.now().strftime('%Y-%m-%d')
    sitemap_xml = f'<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    for path in ['', 'login', 'leaderboard', 'privacy', 'transcript/es', 'transcript/en', 'transcript/fr', 'transcript/zh']:
        sitemap_xml += f'  <url><loc>{request.url_root}{path}</loc><lastmod>{today}</lastmod></url>\n'
    sitemap_xml += '</urlset>'
    return Response(sitemap_xml, mimetype='application/xml')

# --- LÓGICA DE INICIO AUTOMÁTICO ---
def run_server():
    port = int(os.environ.get("PORT", 5000))
    app.run(host='0.0.0.0', port=port, debug=False, use_reloader=False)

if __name__ == "__main__":
    no_browser = '--no-browser' in sys.argv or os.environ.get("MEOW_NO_BROWSER") == "1"
    port = int(os.environ.get("PORT", 5000))

    # Iniciar servidor en hilo secundario
    server_thread = threading.Thread(target=run_server)
    server_thread.daemon = True 
    server_thread.start()
    
    # Esperar a que Flask esté listo
    time.sleep(1.5)
    
    url = f"http://127.0.0.1:{port}/"
    logging.info(f"¡Todo listo! Abriendo {url}")
    if not no_browser:
        webbrowser.open(url)
    
    # Mantener el programa vivo
    while True:
        time.sleep(1)