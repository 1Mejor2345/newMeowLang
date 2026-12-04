(function () {
  const cfg = window.MEOW_CONFIG || {};
  const i18n = cfg.i18n || {};
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const SPEEDS = [1, 1.25, 1.5, 0.75, 0.5];

  let cachedLeaderboard = null;
  let zhScript = cfg.zhScript === 'hant' ? 'hant' : 'hans';

  function setIframeOverlapGuard(hidden) {
    const playerEl = document.getElementById('player');
    if (playerEl) {
      playerEl.style.visibility = hidden ? 'hidden' : '';
    }
  }

  // --- Native <dialog> management + Safari closedby fallback ---
  function initDialogs() {
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const outside = (e, dialog) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      document.querySelectorAll('dialog[closedby="any"]').forEach((dialog) => {
        let pressedOutside = false;
        dialog.addEventListener('pointerdown', (e) => {
          pressedOutside = outside(e, dialog);
        });
        dialog.addEventListener('pointerup', (e) => {
          if (pressedOutside && outside(e, dialog)) dialog.close();
        });
      });
    }

    document.querySelectorAll('[data-open-dialog]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetId = btn.getAttribute('data-open-dialog');
        const dialog = document.getElementById(targetId);
        if (!dialog) return;
        setIframeOverlapGuard(true);
        dialog.showModal();
        if (targetId === 'leaderboardModal') {
          fetchLeaderboard();
        }
      });
    });

    document.querySelectorAll('dialog.meow-dialog').forEach((dialog) => {
      dialog.addEventListener('close', () => {
        setIframeOverlapGuard(false);
        if (dialog.id === 'leaderboardModal') {
          const preview = document.getElementById('videoPreview');
          if (preview) preview.src = '';
        }
        dialog.returnValue = '';
      });
    });
  }

  function openLoginModalWithNote(message) {
    const dialog = document.getElementById('loginModal');
    if (!dialog) {
      alert(message);
      return;
    }
    const existing = dialog.querySelector('.login-prompt-note');
    if (existing) existing.remove();
    if (message) {
      const p = document.createElement('p');
      p.className = 'alert alert-warn login-prompt-note';
      p.style.marginBottom = '0.85rem';
      p.textContent = message;
      dialog.querySelector('.dialog-body')?.prepend(p);
    }
    setIframeOverlapGuard(true);
    dialog.showModal();
  }

  // --- Collapsible Left Creator Picks Sidebar ---
  function initPicksSidebar() {
    const shell = document.getElementById('workspace-shell');
    const toggleBtn = document.getElementById('picks-toggle-btn');
    const panel = document.getElementById('picks-panel');
    if (!shell || !toggleBtn || !panel) return;

    const applyState = (isOpen, persist) => {
      shell.classList.toggle('is-picks-collapsed', !isOpen);
      toggleBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      panel.hidden = !isOpen;
      if (persist) {
        try {
          localStorage.setItem('meow_picks_open', isOpen ? '1' : '0');
        } catch {
          /* ignore storage restrictions */
        }
      }
    };

    let saved = null;
    try {
      saved = localStorage.getItem('meow_picks_open');
    } catch {
      saved = null;
    }

    const narrowMobile = window.matchMedia('(max-width: 959px)').matches;
    const defaultOpen = saved !== null ? saved === '1' : !(narrowMobile && Boolean(cfg.videoId));
    applyState(defaultOpen, false);

    toggleBtn.addEventListener('click', () => {
      const nextOpen = toggleBtn.getAttribute('aria-expanded') !== 'true';
      applyState(nextOpen, true);
    });
  }

  // --- Password visibility toggle (accessible) ---
  function initPasswordToggles() {
    document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = document.getElementById(btn.getAttribute('data-toggle-password'));
        if (!input) return;
        const isShowing = input.type === 'text';
        input.type = isShowing ? 'password' : 'text';
        btn.setAttribute('aria-pressed', String(!isShowing));
        btn.textContent = isShowing ? (i18n.showPwd || 'Show') : (i18n.hidePwd || 'Hide');
      });
    });
  }

  function extractVideoId(url) {
    if (!url) return null;
    const regExp = /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/(?:[^\/\n\s]+\/\S+\/|(?:v|e(?:mbed)?|shorts)\/|.*[?&]v=)|youtu\.be\/)([a-zA-Z0-9_-]{11})/;
    const match = url.match(regExp);
    return match ? match[1] : null;
  }

  function getCleanYouTubeUrl(url) {
    try {
      const urlObj = new URL(url);
      const videoId = urlObj.searchParams.get('v');
      return videoId ? `https://www.youtube.com/watch?v=${videoId}` : url;
    } catch {
      return url;
    }
  }

  // --- Leaderboard (cached in memory + XSS-safe DOM rendering) ---
  function renderLeaderboardRows(data) {
    const tbody = document.querySelector('#leaderboard tbody');
    if (!tbody) return;

    const userFilterVal = (document.getElementById('usernameFilter')?.value || '').toLowerCase();
    const videoFilterVal = (document.getElementById('videoFilter')?.value || '').toLowerCase();

    const filtered = data.filter((entry) => {
      const uMatch = (entry.username || '').toLowerCase().includes(userFilterVal);
      const vMatch = (entry.youtube_link || '').toLowerCase().includes(videoFilterVal);
      return uMatch && vMatch;
    });

    const cols = i18n.tableLabels || ['#', 'User', 'Title', 'Link', 'Correct', 'Total'];
    tbody.replaceChildren();

    if (filtered.length === 0) {
      const emptyRow = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 6;
      cell.textContent = i18n.noScores || 'No scores found.';
      emptyRow.appendChild(cell);
      tbody.appendChild(emptyRow);
      return;
    }

    filtered.forEach((entry, idx) => {
      const tr = document.createElement('tr');

      const rankTh = document.createElement('th');
      rankTh.scope = 'row';
      rankTh.dataset.label = cols[0];
      rankTh.textContent = String(idx + 1);
      tr.appendChild(rankTh);

      const userTd = document.createElement('td');
      userTd.dataset.label = cols[1];
      userTd.textContent = entry.username || '';
      tr.appendChild(userTd);

      const titleTd = document.createElement('td');
      titleTd.dataset.label = cols[2];
      titleTd.textContent = entry.video_title || 'Video';
      tr.appendChild(titleTd);

      const linkTd = document.createElement('td');
      linkTd.dataset.label = cols[3];
      const previewBtn = document.createElement('button');
      previewBtn.type = 'button';
      previewBtn.className = 'btn btn-secondary btn-sm';
      previewBtn.textContent = i18n.linkLabel || 'Preview';
      previewBtn.addEventListener('click', () => showVideo(entry.youtube_link));
      linkTd.appendChild(previewBtn);
      tr.appendChild(linkTd);

      const correctTd = document.createElement('td');
      correctTd.dataset.label = cols[4];
      correctTd.textContent = String(entry.correct_count ?? 0);
      tr.appendChild(correctTd);

      const totalTd = document.createElement('td');
      totalTd.dataset.label = cols[5];
      totalTd.textContent = String(entry.total_transcripts ?? 0);
      tr.appendChild(totalTd);

      tbody.appendChild(tr);
    });
  }

  function populateLeaderboardDatalists(data) {
    const uniqueUsernames = new Set();
    const uniqueLinks = new Set();
    data.forEach((entry) => {
      if (entry.username) uniqueUsernames.add(entry.username);
      if (entry.youtube_link) uniqueLinks.add(entry.youtube_link);
    });

    const usernameDatalist = document.getElementById('usernames');
    if (usernameDatalist) {
      usernameDatalist.replaceChildren();
      uniqueUsernames.forEach((u) => {
        const opt = document.createElement('option');
        opt.value = u;
        usernameDatalist.appendChild(opt);
      });
    }

    const videoDatalist = document.getElementById('youtubeLinks');
    if (videoDatalist) {
      videoDatalist.replaceChildren();
      uniqueLinks.forEach((link) => {
        const opt = document.createElement('option');
        opt.value = link;
        videoDatalist.appendChild(opt);
      });
    }
  }

  function fetchLeaderboard() {
    const tbody = document.querySelector('#leaderboard tbody');
    if (!tbody) return;

    fetch('/leaderboard')
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (!Array.isArray(data)) return;
        cachedLeaderboard = data;
        populateLeaderboardDatalists(data);
        renderLeaderboardRows(data);
      })
      .catch((err) => {
        console.error('Leaderboard fetch error:', err);
        tbody.replaceChildren();
        const errRow = document.createElement('tr');
        const cell = document.createElement('td');
        cell.colSpan = 6;
        cell.textContent = i18n.noScores || 'Could not load leaderboard.';
        errRow.appendChild(cell);
        tbody.appendChild(errRow);
      });
  }

  function filterLeaderboardLocally() {
    if (Array.isArray(cachedLeaderboard)) {
      renderLeaderboardRows(cachedLeaderboard);
    } else {
      fetchLeaderboard();
    }
  }

  function showVideo(videoLink) {
    const videoId = extractVideoId(videoLink);
    const preview = document.getElementById('videoPreview');
    const copyNote = document.getElementById('copy-status');
    if (!preview) return;
    if (videoId) {
      preview.src = `https://www.youtube.com/embed/${videoId}`;
      if (navigator.clipboard) {
        navigator.clipboard.writeText(videoLink).then(() => {
          if (copyNote) copyNote.textContent = i18n.copiedLink || 'Link copied!';
        }).catch(() => {});
      }
    } else {
      preview.src = '';
      if (copyNote) copyNote.textContent = i18n.invalidLink || 'Invalid link.';
    }
  }

  // --- Shared Practice Studio State ---
  let player = null;
  let playerHasError = false;
  let transcriptIndex = 0;
  const transcripts = Array.isArray(cfg.transcripts) ? cfg.transcripts : [];
  let endTime = 0;
  let checkInterval = null;
  let currentTranscript = {};
  let mode = 'easy';
  let correctCount = 0;
  let totalTranscripts = 0;
  let speedIdx = 0;

  function getActiveTranscriptText(entry) {
    if (!entry) return '';
    let raw = '';
    if (cfg.lang === 'zh') {
      raw = (zhScript === 'hant' ? entry.text_hant : entry.text_hans) || entry.text || '';
    } else {
      raw = entry.text || '';
    }
    return raw.replace(/^\d+\.\d+\s*-\s*\d+\.\d+:\s*/, '').trim();
  }

  function filterSentence(sentence) {
    return (sentence || '')
      .normalize('NFKC')
      .replace(/[\u2018\u2019\u2032]/g, "'")
      .replace(/[\r\n\u200B\u2028\u2029\u00A0\-–—]+/g, ' ')
      .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function containsCJK(text) {
    return /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/.test(text);
  }

  function tokenizeForCompare(cleaned) {
    if (!cleaned) return [];
    if (cfg.lang === 'zh' || containsCJK(cleaned)) {
      return cleaned.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]|[\p{L}\p{N}']+/gu) || [];
    }
    return cleaned.split(' ').filter(Boolean);
  }

  // Optional English IPA transcription
  const arpabetToIPA = {
    AA: 'ɑ', AE: 'æ', AH: 'ʌ', AH0: 'ə', AH1: 'ʌ', AH2: 'ʌ',
    AO: 'ɔ', AW: 'aʊ', AX: 'ə', AY: 'aɪ', B: 'b', CH: 'tʃ',
    D: 'd', DH: 'ð', EH: 'ɛ', EH0: 'ɛ', EH1: 'ɛ', EH2: 'ɛ',
    ER: 'ɝ', EY: 'eɪ', F: 'f', G: 'g', H: 'h', HH: 'h',
    IH: 'ɪ', IH0: 'ɪ', IY: 'i', IY1: 'i', IY2: 'i', JH: 'dʒ',
    K: 'k', L: 'l', M: 'm', N: 'n', NG: 'ŋ', OW: 'oʊ',
    OY: 'ɔɪ', P: 'p', R: 'r', S: 's', SH: 'ʃ', T: 't',
    TH: 'θ', UH: 'ʊ', UH1: 'ʊ', UH2: 'ʊ', UW: 'u', V: 'v',
    W: 'w', Y: 'j', Z: 'z', ZH: 'ʒ', AA1: 'ɑ', AA2: 'ɑ',
    AW1: 'aʊ', AW2: 'aʊ', AO1: 'ɔ', AO2: 'ɔ'
  };

  function convertToIPA(text) {
    const ipaEl = document.getElementById('ipa-text');
    if (!ipaEl || typeof window.pronouncing === 'undefined') return;
    const words = text.split(' ').filter(Boolean);
    const ipaTranscription = words.map((word) => {
      const phones = window.pronouncing.phonesForWord(word)[0];
      if (phones) {
        const cleaned = phones.replace(/\d/g, '').trim();
        return cleaned.split(' ').map((p) => arpabetToIPA[p] || p).join('');
      }
      return word;
    }).join(' / ');
    ipaEl.textContent = ipaTranscription ? `/ ${ipaTranscription} /` : '';
  }

  function updatePlayPauseUI(isPlaying) {
    const btn = document.getElementById('play-pause-button');
    const lbl = document.getElementById('play-pause-label');
    if (!btn || !lbl) return;
    btn.dataset.playing = String(isPlaying);
    lbl.textContent = isPlaying ? (i18n.pauseLabel || 'Pause') : (i18n.playLabel || 'Play');
    const svg = btn.querySelector('svg');
    if (svg) {
      svg.innerHTML = isPlaying
        ? '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>'
        : '<polygon points="6 4 20 12 6 20 6 4"/>';
    }
  }

  function updateTranscriptDisplay() {
    const transcriptEl = document.getElementById('current-transcript');
    if (!transcriptEl) return;
    const text = getActiveTranscriptText(currentTranscript);
    if (mode === 'hard') {
      transcriptEl.classList.add('is-hard-cue');
      transcriptEl.textContent = i18n.hardModeCue || 'Audio only — listen and type what you hear.';
    } else {
      transcriptEl.classList.remove('is-hard-cue');
      transcriptEl.textContent = text;
    }
    if (cfg.lang === 'en') {
      convertToIPA(filterSentence(text.toLowerCase()));
    } else if (cfg.lang === 'zh') {
      const ipaEl = document.getElementById('ipa-text');
      if (ipaEl) {
        ipaEl.textContent = (currentTranscript && currentTranscript.pinyin) ? currentTranscript.pinyin : '';
      }
    }
  }

  function updateProgressBadge() {
    const prog = document.getElementById('line-progress');
    if (!prog || transcripts.length === 0) return;
    const activeNum = Math.min(Math.max(transcriptIndex, 1), transcripts.length);
    prog.textContent = `${activeNum} / ${transcripts.length}`;
  }

  function startCheckInterval() {
    clearInterval(checkInterval);
    checkInterval = setInterval(() => {
      if (player && typeof player.getCurrentTime === 'function') {
        if (player.getCurrentTime() >= endTime) {
          player.pauseVideo();
          clearInterval(checkInterval);
        }
      }
    }, 100);
  }

  function showNextTranscript(autoPlay = true) {
    stopRecognitionCleanly();
    const transcriptEl = document.getElementById('current-transcript');
    const resEl = document.getElementById('result');
    const stEl = document.getElementById('status');
    const corEl = document.getElementById('correct-sentence');
    const ytLink = document.getElementById('player-yt-link');
    if (!transcriptEl) return;

    if (transcriptIndex < transcripts.length) {
      currentTranscript = transcripts[transcriptIndex];
      const startTime = parseFloat(currentTranscript.start) || 0;
      endTime = startTime + (parseFloat(currentTranscript.duration) || 3);

      transcriptIndex++;
      updateTranscriptDisplay();
      updateProgressBadge();

      if (ytLink && cfg.videoId) {
        ytLink.href = `https://www.youtube.com/watch?v=${cfg.videoId}&t=${Math.floor(startTime)}s`;
      }

      if (autoPlay && !playerHasError && player && typeof player.seekTo === 'function') {
        player.seekTo(startTime, true);
        player.playVideo();
        startCheckInterval();
      }

      if (resEl) resEl.replaceChildren();
      if (stEl) stEl.textContent = '';
      if (corEl) corEl.replaceChildren();
    } else if (stEl) {
      stEl.textContent = i18n.noMoreTranscripts || 'No more transcripts available.';
    }
  }

  function repeatCurrentTranscript() {
    if (transcriptIndex > 0) {
      transcriptIndex--;
      showNextTranscript(true);
    }
  }

  function showStars() {
    const container = document.getElementById('stars-container');
    if (!container || reducedMotion.matches) return;
    container.style.blockSize = '56px';
    container.classList.remove('hidden');

    for (let i = 0; i < 8; i++) {
      setTimeout(() => {
        const star = document.createElement('span');
        star.className = 'star';
        star.setAttribute('aria-hidden', 'true');
        star.textContent = '★';
        star.style.left = `${Math.random() * 90 + 5}%`;
        container.appendChild(star);
        setTimeout(() => star.remove(), 1400);
      }, i * 110);
    }

    setTimeout(() => {
      container.classList.add('hidden');
      container.style.blockSize = '0';
    }, 1600);
  }

  function playAudioEl(id) {
    const el = document.getElementById(id);
    if (el) el.play().catch(() => {});
  }

  function checkUserInput() {
    stopRecognitionCleanly();
    const checkBtn = document.getElementById('check-button');
    const inputField = document.getElementById('user-input');
    const resultEl = document.getElementById('result');
    const statusEl = document.getElementById('status');
    const correctEl = document.getElementById('correct-sentence');
    const scoreEl = document.getElementById('score');
    if (!inputField || !resultEl || !statusEl || !correctEl) return;

    const rawInput = inputField.value.trim();
    const displayed = getActiveTranscriptText(currentTranscript);
    const filteredTranscript = filterSentence(displayed.toLowerCase());
    const filteredUserInput = filterSentence(rawInput.toLowerCase());

    const expectedTokens = tokenizeForCompare(filteredTranscript);
    const inputTokens = tokenizeForCompare(filteredUserInput);
    const isCJK = cfg.lang === 'zh' || containsCJK(filteredTranscript);

    resultEl.replaceChildren();
    correctEl.replaceChildren();

    if (expectedTokens.length === 0) {
      showNextTranscript(true);
      return;
    }

    let allCorrect = true;

    for (let i = 0; i < expectedTokens.length; i++) {
      const orig = expectedTokens[i];
      const inp = inputTokens[i] || '';
      const span = document.createElement('span');
      if (inp !== orig) {
        allCorrect = false;
        span.className = 'word-bad';
        span.textContent = `✕ ${inp || '_'}`;
        resultEl.appendChild(span);

        const corrToken = document.createElement('span');
        for (let j = 0; j < orig.length; j++) {
          if (inp[j] !== orig[j]) {
            const c = document.createElement('span');
            c.className = 'char-diff';
            c.textContent = orig[j];
            corrToken.appendChild(c);
          } else {
            corrToken.appendChild(document.createTextNode(orig[j]));
          }
        }
        correctEl.appendChild(corrToken);
        if (!isCJK) correctEl.appendChild(document.createTextNode(' '));
      } else {
        span.className = 'word-ok';
        span.textContent = `✓ ${inp}`;
        resultEl.appendChild(span);
        correctEl.appendChild(document.createTextNode(isCJK ? orig : `${orig} `));
      }
      if (!isCJK) resultEl.appendChild(document.createTextNode(' '));
    }

    if (inputTokens.length > expectedTokens.length) {
      allCorrect = false;
      for (let i = expectedTokens.length; i < inputTokens.length; i++) {
        const extra = document.createElement('span');
        extra.className = 'word-bad';
        extra.textContent = `✕ ${inputTokens[i]}`;
        resultEl.appendChild(extra);
        if (!isCJK) resultEl.appendChild(document.createTextNode(' '));
      }
    }

    totalTranscripts++;

    if (allCorrect) {
      correctCount++;
      statusEl.textContent = i18n.statusCorrect || '✓ Correct!';
      correctEl.replaceChildren();
      showStars();
      playAudioEl('successSound');
      if (checkBtn) checkBtn.disabled = true;
      inputField.disabled = true;
      setTimeout(() => {
        showNextTranscript(true);
        inputField.value = '';
        if (checkBtn) checkBtn.disabled = false;
        inputField.disabled = false;
        inputField.focus();
      }, 1700);
    } else {
      statusEl.textContent = i18n.statusIncorrect || '✕ Incorrect — expected:';
      playAudioEl('incorrectSound');
    }

    if (scoreEl) scoreEl.textContent = `${correctCount}/${totalTranscripts}`;
  }

  function submitScore(finalScore) {
    const [correct, total] = finalScore.split('/');
    const rawLink = player && typeof player.getVideoUrl === 'function'
      ? player.getVideoUrl()
      : `https://www.youtube.com/watch?v=${cfg.videoId || ''}`;
    const youtubeLink = getCleanYouTubeUrl(rawLink);

    fetch('/submit_score', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        correctCount: Number(correct),
        totalTranscripts: Number(total),
        youtubeLink
      })
    })
      .then((res) => {
        if (res.ok) {
          fetchLeaderboard();
          const lbDialog = document.getElementById('leaderboardModal');
          if (lbDialog) {
            setIframeOverlapGuard(true);
            lbDialog.showModal();
          }
        }
      })
      .catch((err) => console.error('Submit score error:', err));
  }

  // --- Robust Voice Dictation (Web Speech API + clear non-blocking status feedback) ---
  let recognition = null;
  let recordingInterval = null;
  let micWatchdog = null;
  let isRecording = false;
  let hasStarted = false;
  let stoppedByUser = false;

  function showMicStatus(message) {
    const el = document.getElementById('mic-status');
    if (!el) return;
    if (!message) {
      el.textContent = '';
      el.classList.add('hidden');
    } else {
      el.textContent = message;
      el.classList.remove('hidden');
    }
  }

  function getActiveSpeechLang() {
    if (cfg.lang === 'zh') {
      return zhScript === 'hant' ? 'zh-TW' : 'zh-CN';
    }
    return cfg.speechLang || 'en-US';
  }

  function resetMicButton() {
    isRecording = false;
    hasStarted = false;
    clearInterval(recordingInterval);
    clearTimeout(micWatchdog);
    const btn = document.getElementById('mic-button');
    const lbl = document.getElementById('mic-label');
    if (!btn) return;
    btn.classList.remove('btn-recording', 'btn');
    btn.classList.add('btn-secondary');
    btn.setAttribute('aria-pressed', 'false');
    if (lbl) lbl.textContent = i18n.micIdle || 'Dictate';
  }

  function stopRecognitionCleanly() {
    if (!isRecording || !recognition) return;
    stoppedByUser = true;
    try {
      recognition.stop();
    } catch {
      try { recognition.abort(); } catch {}
    }
    resetMicButton();
  }

  function mapMicErrorMessage(errorCode) {
    switch (errorCode) {
      case 'not-allowed':
      case 'service-not-allowed':
        return i18n.micNotAllowed || 'Microphone permission denied.';
      case 'audio-capture':
        return i18n.micNoDevice || 'No microphone detected.';
      case 'network':
        return i18n.micNetwork || 'Speech service unavailable in this browser window. Try Chrome or Edge.';
      case 'no-speech':
        return i18n.micNoSpeech || 'No speech heard. Try again.';
      case 'language-not-supported':
        return i18n.micLangUnsupported || 'Language not supported for dictation here.';
      default:
        return i18n.micUnavailable || 'Could not start speech dictation.';
    }
  }

  function toggleRecognition() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      showMicStatus(i18n.noSpeechSupport || 'Voice dictation is not supported in this browser.');
      return;
    }

    if (isRecording) {
      stopRecognitionCleanly();
      return;
    }

    showMicStatus('');
    stoppedByUser = false;
    hasStarted = false;
    let hadSpeechResult = false;
    const startedAt = Date.now();

    // Fresh instance per session avoids Chromium stale-state failures after stop()
    const rec = new SpeechRec();
    rec.lang = getActiveSpeechLang();
    rec.interimResults = true;
    rec.continuous = true;
    recognition = rec;

    let sessionErrorShown = false;

    rec.onstart = () => {
      hasStarted = true;
      clearTimeout(micWatchdog);
      showMicStatus(i18n.micListeningHint || '🎙 Listening — speak clearly, then click again to stop.');
    };

    rec.onaudiostart = () => {
      hasStarted = true;
      clearTimeout(micWatchdog);
    };

    rec.onresult = (event) => {
      hasStarted = true;
      hadSpeechResult = true;
      clearTimeout(micWatchdog);
      showMicStatus('');
      const chunks = [];
      for (let i = 0; i < event.results.length; i++) {
        chunks.push(event.results[i][0].transcript.trim());
      }
      const joined = cfg.lang === 'zh'
        ? chunks.join('')
        : chunks.join(' ').toLowerCase();
      const input = document.getElementById('user-input');
      if (input) input.value = joined.trim();
    };

    rec.onerror = (event) => {
      clearTimeout(micWatchdog);
      if (event.error === 'aborted' && stoppedByUser) return;
      sessionErrorShown = true;
      showMicStatus(mapMicErrorMessage(event.error));
      resetMicButton();
    };

    rec.onend = () => {
      clearTimeout(micWatchdog);
      const wasActive = isRecording;
      const startedBeforeEnd = hasStarted;
      const userEnded = stoppedByUser;
      const elapsed = Date.now() - startedAt;
      resetMicButton();
      if (!sessionErrorShown && !hadSpeechResult && (wasActive || userEnded)) {
        showMicStatus(
          (!startedBeforeEnd || elapsed < 700)
            ? (i18n.micNetwork || 'Speech service unavailable here. Try opening in Chrome or Edge.')
            : (i18n.micNoSpeech || 'No speech detected. Check your microphone permission or open in Chrome/Edge.')
        );
      } else if (hadSpeechResult) {
        showMicStatus('');
      }
    };

    try {
      rec.start();
      isRecording = true;
      const btn = document.getElementById('mic-button');
      const lbl = document.getElementById('mic-label');
      if (btn) {
        btn.classList.remove('btn-secondary');
        btn.classList.add('btn-recording');
        btn.setAttribute('aria-pressed', 'true');
      }
      let dots = 0;
      if (lbl) lbl.textContent = i18n.micRecording || 'Listening...';
      recordingInterval = setInterval(() => {
        dots = (dots + 1) % 4;
        if (lbl) lbl.textContent = `${i18n.micRecordingBase || 'Listening'}${'.'.repeat(dots)}`;
      }, 500);

      // Guard if Chromium silently hangs waiting on an embedded-pane permission prompt or speech service
      micWatchdog = setTimeout(() => {
        if (isRecording && !hasStarted) {
          stoppedByUser = true;
          try { rec.abort(); } catch {}
          resetMicButton();
          showMicStatus(i18n.micUnavailable || 'Microphone did not start. Allow mic permission or open in Chrome/Edge.');
        }
      }, 4500);
    } catch (err) {
      resetMicButton();
      showMicStatus(mapMicErrorMessage(err?.name === 'NotAllowedError' ? 'not-allowed' : ''));
    }
  }

  function insertSpecialCharacter(char) {
    const input = document.getElementById('user-input');
    if (!input) return;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    input.value = input.value.slice(0, start) + char + input.value.slice(end);
    input.selectionStart = input.selectionEnd = start + char.length;
    input.focus();
  }

  // --- YouTube IFrame API setup ---
  window.onYouTubeIframeAPIReady = function () {
    if (!cfg.videoId || !document.getElementById('player')) return;
    playerHasError = false;
    player = new YT.Player('player', {
      height: '360',
      width: '640',
      videoId: cfg.videoId,
      playerVars: {
        origin: window.location.origin,
        controls: 1,
        modestbranding: 1,
        rel: 0,
        fs: 1
      },
      events: {
        onReady: () => {
          if (transcripts.length > 0) {
            if (transcriptIndex === 0) {
              showNextTranscript(false);
            } else if (currentTranscript && typeof player.seekTo === 'function') {
              player.seekTo(parseFloat(currentTranscript.start) || 0, true);
            }
          }
        },
        onError: (event) => {
          playerHasError = true;
          const notice = document.getElementById('player-embed-notice');
          const noticeText = document.getElementById('player-embed-text');
          if (notice && noticeText) {
            const code = event?.data;
            noticeText.textContent = (code === 101 || code === 150)
              ? (i18n.embedBlocked || 'Embedding disabled by video owner.')
              : (i18n.playerError || 'Video playback error.');
            notice.classList.remove('hidden');
          }
          if (transcriptIndex === 0 && transcripts.length > 0) {
            showNextTranscript(false);
          }
        },
        onStateChange: (event) => {
          if (event.data === YT.PlayerState.PLAYING) {
            updatePlayPauseUI(true);
            startCheckInterval();
          } else {
            updatePlayPauseUI(false);
            clearInterval(checkInterval);
          }
        }
      }
    });
  };

  // --- Init ---
  document.addEventListener('DOMContentLoaded', () => {
    initDialogs();
    initPicksSidebar();
    initPasswordToggles();

    // Prevent double-submit on videos that require slower audio extraction
    const loadForm = document.getElementById('load-video-form');
    const loadBtn = document.getElementById('load-video-button');
    if (loadForm && loadBtn) {
      loadForm.addEventListener('submit', () => {
        loadBtn.disabled = true;
        loadBtn.setAttribute('aria-busy', 'true');
      });
    }

    // Home "Ready?" button: smooth scroll down and focus URL input
    const readyBtn = document.getElementById('ready-button');
    if (readyBtn) {
      readyBtn.addEventListener('click', (e) => {
        const target = document.getElementById('load-video-section');
        const urlInput = document.getElementById('video-url');
        if (target) {
          e.preventDefault();
          target.scrollIntoView({
            behavior: reducedMotion.matches ? 'auto' : 'smooth',
            block: 'center'
          });
          setTimeout(() => urlInput?.focus({ preventScroll: true }), 250);
        }
      });
    }

    const usernameFilter = document.getElementById('usernameFilter');
    const videoFilter = document.getElementById('videoFilter');
    if (usernameFilter) usernameFilter.addEventListener('input', filterLeaderboardLocally);
    if (videoFilter) {
      videoFilter.addEventListener('input', () => {
        filterLeaderboardLocally();
        const vid = extractVideoId(videoFilter.value);
        const preview = document.getElementById('videoPreview');
        if (preview) preview.src = vid ? `https://www.youtube.com/embed/${vid}` : '';
      });
    }

    if (cfg.videoId) {
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      document.head.appendChild(tag);

      // Render line 1 right away so UI and timing bounds are ready before iframe loads
      if (transcripts.length > 0) {
        showNextTranscript(false);
      }
    }

    // Play / Pause single toggle
    document.getElementById('play-pause-button')?.addEventListener('click', () => {
      if (!player || playerHasError) return;
      const state = typeof player.getPlayerState === 'function' ? player.getPlayerState() : -1;
      if (state === YT.PlayerState.PLAYING) {
        player.pauseVideo();
      } else {
        if (transcriptIndex > 0 && currentTranscript) {
          const curTime = typeof player.getCurrentTime === 'function' ? player.getCurrentTime() : 0;
          const clipStart = parseFloat(currentTranscript.start) || 0;
          if (curTime < clipStart || curTime >= endTime - 0.15) {
            player.seekTo(clipStart, true);
          }
        }
        player.playVideo();
        startCheckInterval();
      }
    });

    document.getElementById('next-button')?.addEventListener('click', () => {
      showNextTranscript(true);
      const input = document.getElementById('user-input');
      if (input) input.value = '';
    });

    document.getElementById('repeat-button')?.addEventListener('click', repeatCurrentTranscript);

    const speedBtn = document.getElementById('speed-button');
    if (speedBtn) {
      speedBtn.addEventListener('click', () => {
        speedIdx = (speedIdx + 1) % SPEEDS.length;
        const nextSpeed = SPEEDS[speedIdx];
        if (player && typeof player.setPlaybackRate === 'function') {
          player.setPlaybackRate(nextSpeed);
        }
        speedBtn.textContent = `${i18n.speedPrefix || 'Speed'}: ${nextSpeed}x`;
      });
    }

    const easyBtn = document.getElementById('easy-mode-button');
    const hardBtn = document.getElementById('hard-mode-button');
    const transcriptionTitle = document.getElementById('transcription');
    const transcriptTextEl = document.getElementById('current-transcript');

    easyBtn?.addEventListener('click', () => {
      mode = 'easy';
      easyBtn.setAttribute('aria-pressed', 'true');
      hardBtn?.setAttribute('aria-pressed', 'false');
      if (transcriptionTitle) transcriptionTitle.textContent = i18n.modeEasyTitle || 'Type what you read';
      updateTranscriptDisplay();
    });

    hardBtn?.addEventListener('click', () => {
      mode = 'hard';
      hardBtn.setAttribute('aria-pressed', 'true');
      easyBtn?.setAttribute('aria-pressed', 'false');
      if (transcriptionTitle) transcriptionTitle.textContent = i18n.modeHardTitle || 'Type what you hear';
      updateTranscriptDisplay();
    });

    // Simplified <-> Traditional Chinese live switcher
    const zhSwitchBtns = document.querySelectorAll('#zh-script-switch button[data-zh-script]');
    zhSwitchBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextScript = btn.getAttribute('data-zh-script') === 'hant' ? 'hant' : 'hans';
        if (nextScript === zhScript) return;
        zhScript = nextScript;
        zhSwitchBtns.forEach((b) => {
          b.setAttribute('aria-pressed', String(b.getAttribute('data-zh-script') === zhScript));
        });
        document.documentElement.lang = zhScript === 'hant' ? 'zh-TW' : 'zh-CN';
        const hiddenInput = document.getElementById('zh-script-input');
        if (hiddenInput) hiddenInput.value = zhScript;
        stopRecognitionCleanly();
        updateTranscriptDisplay();
      });
    });

    const startGameBtn = document.getElementById('start-game-button');
    startGameBtn?.addEventListener('click', () => {
      fetch('/check_login')
        .then((res) => res.json())
        .then((data) => {
          if (!data.logged_in) {
            openLoginModalWithNote(i18n.loginRequired || 'Please log in to start the game.');
            return;
          }
          const active = startGameBtn.dataset.active === 'true';
          if (!active) {
            correctCount = 0;
            totalTranscripts = 0;
            startGameBtn.dataset.active = 'true';
            startGameBtn.textContent = i18n.endGame || 'End Game';
            document.getElementById('score-display')?.classList.remove('hidden');
            const scoreEl = document.getElementById('score');
            if (scoreEl) scoreEl.textContent = '0/0';
            transcriptTextEl?.classList.add('unselectable');
          } else {
            const finalScore = `${correctCount}/${totalTranscripts}`;
            if (correctCount === totalTranscripts && totalTranscripts > 0 && document.getElementById('winSound')) {
              playAudioEl('winSound');
            } else {
              playAudioEl('abortGameSound');
            }
            submitScore(finalScore);
            const stEl = document.getElementById('status');
            if (stEl) stEl.textContent = `${i18n.finalScorePrefix || 'Your final score is'} ${finalScore}`;
            startGameBtn.dataset.active = 'false';
            startGameBtn.textContent = i18n.startGame || 'Start Game';
            document.getElementById('score-display')?.classList.add('hidden');
            transcriptTextEl?.classList.remove('unselectable');
          }
        })
        .catch(() => {
          showMicStatus(i18n.loginCheckError || 'Could not verify login status. Please try again.');
        });
    });

    document.getElementById('check-button')?.addEventListener('click', checkUserInput);

    // IME-safe Enter check (Chrome + Safari keyCode === 229 fallback for Chinese Pinyin IME)
    document.getElementById('user-input')?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        if (event.isComposing || event.keyCode === 229) {
          return;
        }
        document.getElementById('check-button')?.click();
      }
    });

    document.getElementById('mic-button')?.addEventListener('click', toggleRecognition);

    document.querySelectorAll('.char-btn[data-char]').forEach((btn) => {
      btn.addEventListener('click', () => insertSpecialCharacter(btn.getAttribute('data-char')));
    });

    const ipaCheckbox = document.getElementById('ipa-checkbox');
    const ipaBox = document.getElementById('ipa-text');
    ipaCheckbox?.addEventListener('change', () => {
      if (!ipaBox) return;
      ipaBox.classList.toggle('hidden', !ipaCheckbox.checked);
    });
  });
})();
