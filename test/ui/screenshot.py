# Visual check of the renderer with the mocked API.
# Usage: python3 test/ui/screenshot.py <out_dir>
import os
import sys
from playwright.sync_api import sync_playwright

root = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
index = f"file://{root}/src/renderer/index.html"
mock = open(os.path.join(root, 'test', 'ui', 'mock-sg.js')).read()
out = sys.argv[1] if len(sys.argv) > 1 else '.'

shots = [
    ('login', 'login', None),
    ('home', 'home', None),
    ('play', 'home', "document.querySelector('.instance-card').click()"),
    ('playing', 'playing', "document.querySelector('.instance-card').click()"),
    ('settings', 'home', "document.querySelector('#nav-settings').click()"),
    ('permissions', 'home', "document.querySelector('#nav-permissions').click()"),
    ('libraries', 'home', "document.querySelector('#nav-libraries').click()"),
    ('skins', 'home', "document.querySelector('#nav-skins').click()"),
    ('screenshots', 'home', "document.querySelector('#nav-gallery').click()"),
    ('analytics', 'home', "document.querySelector('#nav-analytics').click()"),
    ('modrinth', 'home', "document.querySelector('#nav-libraries').click(); setTimeout(() => document.querySelector('#btn-lib-modrinth').click(), 300)"),
    ('bug', 'home', "document.querySelector('#btn-report-bug-home').click()"),
    ('settings-bottom', 'home', "document.querySelector('#nav-settings').click(); setTimeout(() => { const v = document.querySelector('#view-settings'); (v.querySelector('.view-scroll') || v).scrollTop = 99999; document.querySelectorAll('#view-settings *').forEach(e => { if (e.scrollHeight > e.clientHeight + 50) e.scrollTop = 99999; }); }, 300)"),
    ('home-es', 'home&lang=es', None),
    ('play-es', 'home&lang=es', "document.querySelector('.instance-card').click()"),
    ('settings-es', 'home&lang=es', "document.querySelector('#nav-settings').click()"),
]

errors = []
with sync_playwright() as p:
    browser = p.chromium.launch()
    for name, scenario, action in shots:
        page = browser.new_page(viewport={'width': 1180, 'height': 740}, device_scale_factor=1)
        page.on('pageerror', lambda e, n=name: errors.append(f'{n}: {e}'))
        page.on('console', lambda m, n=name: m.type == 'error' and errors.append(f'{n} console: {m.text}'))
        if 'lang=es' in scenario:
            page.add_init_script("try { localStorage.setItem('sg.lang', 'es'); } catch (e) {}")
        page.add_init_script(mock)
        page.goto(f"{index}?scenario={scenario}")
        page.wait_for_timeout(600)
        if action:
            page.evaluate(action)
            page.wait_for_timeout(700)
        page.screenshot(path=os.path.join(out, f'{name}.png'))
        page.close()
    browser.close()

print('\n'.join(errors) if errors else 'no page errors')
