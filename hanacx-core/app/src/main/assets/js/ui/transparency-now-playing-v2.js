    /* adjustable UI transparency + Now Playing v2 control panel.
 - Transparency is CSS-variable driven (--ui-pct / --ui-blur / --np-pct / --np-ambient), saved in localStorage.
 - The Now Playing panel only calls existing, already-wired controls (updateDspParam, applySoundLabPreset,
 stem mixer, bypass, sleep timer). It does not add new audio nodes. */
    (() => {
        'use strict';
        const $ = id => document.getElementById(id);
        const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

        /* ---------------- A. UI transparency ---------------- */
        const LOOK_KEY = 'hx.ui.look.v1';
        const LIMITS = { opacity: [0, 100], blur: [0, 40], np: [30, 100], ambient: [0, 80], cover: [20, 100], coverBlur: [0, 50] };
        const look = { opacity: 100, blur: 26, np: 100, ambient: 45, ambientOn: false, coverBg: false, cover: 85, coverBlur: 14, clearBg: true, v: 79 };  /* cover glow behind Now Playing starts OFF */
        try {
            const s = JSON.parse(localStorage.getItem(LOOK_KEY) || '{}');
            Object.keys(LIMITS).forEach(k => {
                if (Number.isFinite(s[k])) look[k] = clamp(Math.round(s[k]), LIMITS[k][0], LIMITS[k][1]);
            });
            if (typeof s.ambientOn === 'boolean' && s.v === 79) look.ambientOn = s.ambientOn;
            if (typeof s.coverBg === 'boolean') look.coverBg = s.coverBg;
            if (typeof s.clearBg === 'boolean') look.clearBg = s.clearBg;
        } catch (_) {}
        window.__UI_LOOK = look;

        const saveLook = () => { try { localStorage.setItem(LOOK_KEY, JSON.stringify(look)); } catch (_) {} };
        const fmtLook = k => ((k === 'blur' || k === 'coverBlur') ? look[k] + 'px' : look[k] + '%');

        function applyUiLook() {
            const s = document.documentElement.style;
            s.setProperty('--ui-pct', look.opacity + '%');
            s.setProperty('--ui-blur', look.blur + 'px');
            // Light themes normally have no blur; once panels become see-through they need some.
            s.setProperty('--ui-blur-theme', (look.opacity < 100 ? look.blur : 0) + 'px');
            // cover-background mode = opaque page + the cover image at its own strength / sharpness
            document.documentElement.setAttribute('data-np-cover', look.coverBg ? 'on' : 'off');
            document.documentElement.setAttribute('data-np-clear', look.clearBg ? 'on' : 'off');
            document.documentElement.setAttribute('data-ui-clear', look.opacity <= 40 ? 'on' : 'off');
            document.querySelectorAll('[data-look-clear]').forEach(b => {
                b.textContent = look.clearBg ? 'ON' : 'OFF';
                b.setAttribute('aria-pressed', String(look.clearBg));
                b.classList.toggle('aura-accent-pill', look.clearBg);
                b.classList.toggle('aura-subsurface', !look.clearBg);
            });
            s.setProperty('--np-cover-blur', look.coverBlur + 'px');
            s.setProperty('--np-pct', (look.coverBg ? 100 : look.np) + '%');
            s.setProperty('--np-ambient', (look.coverBg ? look.cover / 100 : (look.ambientOn ? look.ambient / 100 : 0)).toFixed(2));
            document.querySelectorAll('[data-look-cover]').forEach(b => {
                b.textContent = look.coverBg ? 'ON' : 'OFF';
                b.setAttribute('aria-pressed', String(look.coverBg));
                b.classList.toggle('aura-accent-pill', look.coverBg);
                b.classList.toggle('aura-subsurface', !look.coverBg);
            });
            document.querySelectorAll('[data-look-val]').forEach(el => { el.textContent = fmtLook(el.dataset.lookVal); });
            document.querySelectorAll('input[data-look-key]').forEach(inp => {
                const v = String(look[inp.dataset.lookKey]);
                if (inp.value !== v) inp.value = v;
            });
            document.querySelectorAll('[data-look-ambient]').forEach(b => {
                b.textContent = look.ambientOn ? 'ON' : 'OFF';
                b.setAttribute('aria-pressed', String(look.ambientOn));
                b.classList.toggle('aura-accent-pill', look.ambientOn);
                b.classList.toggle('aura-subsurface', !look.ambientOn);
            });
        }

        const LOOK_PRESETS = {
            solid: { opacity: 100, blur: 26, np: 100 },
            frost: { opacity: 55, blur: 14, np: 70 },
            glass: { opacity: 24, blur: 6, np: 40 },
            clear: { opacity: 10, blur: 0, np: 25 },
            crisp: { opacity: 0, blur: 0, np: 20 }
        };
        window.applyUiLookPreset = name => {
            const p = LOOK_PRESETS[name];
            if (!p) return;
            Object.assign(look, p);
            applyUiLook(); saveLook();
        };
        window.resetUiLook = () => {
            Object.assign(look, LOOK_PRESETS.solid, { ambient: 45, ambientOn: true, coverBg: false, cover: 85, coverBlur: 14, clearBg: true });
            applyUiLook(); saveLook();
            if (typeof showToast === 'function') showToast('รีเซ็ตความโปร่งใส UI แล้ว');
        };
        window.setUiLook = (key, raw) => {
            const lim = LIMITS[key], v = Number(raw);
            if (!lim || !Number.isFinite(v)) return;
            look[key] = clamp(Math.round(v), lim[0], lim[1]);
            applyUiLook(); saveLook();
        };
        window.toggleLookAmbient = () => { look.ambientOn = !look.ambientOn; applyUiLook(); saveLook(); };
        window.toggleLookClear = () => { look.clearBg = !look.clearBg; applyUiLook(); saveLook(); };
        window.toggleLookCover = () => { look.coverBg = !look.coverBg; applyUiLook(); saveLook(); if (look.coverBg) { syncNpAmbient(); updateCoverColor(true); } };

        function lookRow(key, label) {
            const [mn, mx] = LIMITS[key];
            return `<label class="np-field">
                <span class="np-field-head"><span class="font-medium">${label}</span><strong class="tnum" data-look-val="${key}">${fmtLook(key)}</strong></span>
                <input type="range" class="hx-slider w-full" min="${mn}" max="${mx}" step="1" value="${look[key]}" data-look-key="${key}" oninput="setUiLook('${key}', this.value)" aria-label="${label}">
            </label>`;
        }

        function lookInner() {
            return `
                <div class="np-chip-row" aria-label="พรีเซ็ตความโปร่งใส">
                    ${[['solid', 'ทึบ'], ['frost', 'กระจกฝ้า'], ['glass', 'กระจกใส'], ['clear', 'โปร่งมาก'], ['crisp', 'ใสแจ๋ว']].map(([id, l]) =>
                        `<button type="button" class="aura-ctrl aura-subsurface tnum font-semibold" onclick="applyUiLookPreset('${id}')">${l}</button>`).join('')}
                </div>
                ${lookRow('opacity', 'ความทึบของแผงและการ์ด')}
                ${lookRow('blur', 'ความเบลอพื้นหลังกระจก')}
                ${lookRow('np', 'ความทึบพื้นหลังหน้า Now Playing')}
                <div class="flex items-center justify-between gap-2 pt-1">
                    <span class="text-xs font-medium">ภาพเบลอจากปกเพลงเป็นพื้นหลัง</span>
                    <button type="button" data-look-ambient onclick="toggleLookAmbient()" class="px-3 py-1.5 aura-ctrl tnum micro-label font-semibold ${look.ambientOn ? 'aura-accent-pill' : 'aura-subsurface'}" aria-pressed="${look.ambientOn}">${look.ambientOn ? 'ON' : 'OFF'}</button>
                </div>
                ${lookRow('ambient', 'ความเข้มภาพพื้นหลังจากปก')}
                <div class="flex items-center justify-between gap-2 pt-2" style="border-top:1px solid var(--border-hairline)">
                    <span class="text-xs font-medium">ซ่อนหน้าแอปที่อยู่ข้างหลัง Now Playing (เห็นแต่แสงและสีพื้นหลัง ไม่มีอะไรมาบัง)</span>
                    <button type="button" data-look-clear onclick="toggleLookClear()" class="px-3 py-1.5 aura-ctrl tnum micro-label font-semibold ${look.clearBg ? 'aura-accent-pill' : 'aura-subsurface'}" aria-pressed="${look.clearBg}">${look.clearBg ? 'ON' : 'OFF'}</button>
                </div>
                <div class="flex items-center justify-between gap-2 pt-2" style="border-top:1px solid var(--border-hairline)">
                    <span class="text-xs font-medium flex items-center gap-2"><span class="np-cover-swatch" aria-hidden="true"></span>ใช้ปกเพลงเป็นพื้นหลัง (ไม่ใสทะลุ เห็นเป็นรูปปกและสีจากปก)</span>
                    <button type="button" data-look-cover onclick="toggleLookCover()" class="px-3 py-1.5 aura-ctrl tnum micro-label font-semibold ${look.coverBg ? 'aura-accent-pill' : 'aura-subsurface'}" aria-pressed="${look.coverBg}">${look.coverBg ? 'ON' : 'OFF'}</button>
                </div>
                ${lookRow('cover', 'ความเข้มของรูปปก')}
                ${lookRow('coverBlur', 'ความเบลอของรูปปก (0 = ชัด)')}
                <p class="micro-label" style="color:var(--text-muted)">เห็นผลชัดที่สุดเมื่อมีภาพพื้นหลังหรือปกเพลง • ปรับได้ถึง 0% • เบลอ 0px = เห็นภาพหลังคมชัดที่สุด • ค่าถูกจำไว้ในเครื่อง</p>`;
        }

        window.renderUiLookControls = () => `
            <div class="aura-card p-5 flex flex-col gap-3.5">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <span class="text-xs font-semibold block">ความโปร่งใส UI (Transparency)</span>
                        <span class="micro-label" style="color: var(--text-secondary);">ปรับความทึบ/เบลอของการ์ด แถบเมนู และหน้า Now Playing</span>
                    </div>
                    <button type="button" onclick="resetUiLook()" class="px-3 py-1.5 aura-ctrl aura-subsurface tnum micro-label font-semibold">รีเซ็ต</button>
                </div>
                ${lookInner()}
            </div>`;

        /* ---------------- B. Now Playing backdrop (transparency + blurred cover) ---------------- */
        function syncNpAmbient() {
            const img = $('np-cover-img'), amb = $('np-ambient');
            if (!amb) return;
            const src = img && !img.classList.contains('hidden') ? (img.getAttribute('src') || '') : '';
            if (amb.dataset.src === src) return;
            amb.dataset.src = src;
            amb.style.backgroundImage = src ? 'url("' + src.replace(/"/g, '%22') + '")' : 'none';
            updateCoverColor(false);
        }

        /* dominant colour of the current cover -> --np-cover-color (swatch) / --np-cover-tint (page base) */
        let colorSrc = null;
        function updateCoverColor(force) {
            const img = $('np-cover-img');
            const src = img && !img.classList.contains('hidden') ? (img.getAttribute('src') || '') : '';
            const root = document.documentElement.style;
            if (!force && src === colorSrc) return;
            colorSrc = src;
            const clear = () => { root.removeProperty('--np-cover-color'); root.removeProperty('--np-cover-tint'); };
            if (!src) { clear(); return; }
            const im = new Image();
            im.onload = () => {
                try {
                    const c = document.createElement('canvas'); c.width = c.height = 24;
                    const x = c.getContext('2d', { willReadFrequently: true });
                    x.drawImage(im, 0, 0, 24, 24);
                    const d = x.getImageData(0, 0, 24, 24).data;
                    let r = 0, g = 0, b = 0, w = 0;
                    for (let i = 0; i < d.length; i += 4) {
                        if (d[i + 3] < 128) continue;
                        const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
                        const wt = 0.15 + (mx - mn) / 255;     // favour colourful pixels over grey
                        r += d[i] * wt; g += d[i + 1] * wt; b += d[i + 2] * wt; w += wt;
                    }
                    if (!w || colorSrc !== src) return;
                    const col = 'rgb(' + Math.round(r / w) + ',' + Math.round(g / w) + ',' + Math.round(b / w) + ')';
                    root.setProperty('--np-cover-color', col);
                    root.setProperty('--np-cover-tint', 'color-mix(in srgb, ' + col + ' 60%, var(--bg-chassis))');
                } catch (_) { clear(); }   // cross-origin image: fall back to theme colour
            };
            im.onerror = clear;
            if (/^https?:/i.test(src)) im.crossOrigin = 'anonymous';
            im.src = src;
        }

        let ticker = 0;
        const stopTicker = () => { clearInterval(ticker); ticker = 0; };
        const baseOpen = window.openNowPlayingDrawer, baseClose = window.closeNowPlayingDrawer;
        window.openNowPlayingDrawer = function () {
            baseOpen.apply(this, arguments);
            const bd = $('np-backdrop'); if (bd) bd.classList.remove('hidden');
            syncNpAmbient();
            stopTicker(); ticker = setInterval(syncNpAmbient, 800);
        };
        window.closeNowPlayingDrawer = function () {
            baseClose.apply(this, arguments);
            const bd = $('np-backdrop'); if (bd) bd.classList.add('hidden');
            stopTicker();
        };

        applyUiLook();
    })();
