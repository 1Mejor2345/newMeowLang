import os
import threading
import time
import webbrowser
from flask import Flask, render_template, send_from_directory, redirect

app = Flask(__name__)

# Redirección raíz a inglés por defecto
@app.route('/')
def index():
    return redirect('/en')

# Rutas de Idiomas
@app.route('/en')
def landing_en():
    return render_template('landing-en.html')

@app.route('/es')
def landing_es():
    return render_template('landing-es.html')

@app.route('/fr')
def landing_fr():
    return render_template('landing-fr.html')

@app.route('/zh')
def landing_zh():
    return render_template('landing-zh.html')

# Ruta de Descarga
@app.route('/download')
def download_file():
    try:
        return send_from_directory('static', 'MeowLang.zip', as_attachment=True)
    except Exception as e:
        return f"Error: Falta 'MeowLang.zip' en static. ({e})"

@app.route('/googlef91f4fd776da7f06.html')
def google_verification():
    # Asume que el archivo html está en la misma carpeta que web_server.py
    return send_from_directory('.', 'googlef91f4fd776da7f06.html')

@app.route('/sitemap.xml')
def sitemap():
    return send_from_directory('.', 'sitemap.xml')

@app.route('/robots.txt')
def robots():
    return send_from_directory('.', 'robots.txt')

import sys

def run_server():
    port = int(os.environ.get("PORT", 8080))
    app.run(host='0.0.0.0', port=port, debug=False, use_reloader=False)

if __name__ == "__main__":
    no_browser = '--no-browser' in sys.argv or os.environ.get("MEOW_NO_BROWSER") == "1"
    port = int(os.environ.get("PORT", 8080))

    server_thread = threading.Thread(target=run_server)
    server_thread.daemon = True 
    server_thread.start()
    
    time.sleep(1.5)
    if not no_browser:
        webbrowser.open(f"http://127.0.0.1:{port}/")
    
    while True:
        time.sleep(1)