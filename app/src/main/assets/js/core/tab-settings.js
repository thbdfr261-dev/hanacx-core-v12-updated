        /* ----------------------------------------------------------------------
 10. TAB 4: SETTINGS (`ตั้งค่า`)
 ---------------------------------------------------------------------- */
        const SETTINGS_CATEGORIES = [
            { id: 'audio', title: 'Audio Output & Generators', desc: 'Buffer size, Sample rate, แหล่งกำเนิดเสียงทดสอบ (Synth / Pink Noise / Sine Sweep)', icon: 'sliders' },
            { id: 'visuals', title: 'Theme & Appearance', desc: 'เปลี่ยน 5 ธีมวัสดุฮาร์ดแวร์, สีเน้นอิสระ, Dot-Matrix, รูปพื้นหลัง และรูปปกเพลง', icon: 'palette' },
            { id: 'matrix', title: 'Connection Matrix', desc: 'ตรวจสอบสถานะการเชื่อมต่อโค้ดจริง: เชื่อมต่อแล้ว, มีโครงสร้าง, ต้องยืนยัน, แนวคิด', icon: 'git-merge' },
            { id: 'audit', title: 'Audio System Intelligence Audit', desc: 'ตรวจเหตุการณ์จริง WebView, Audio Focus, Native, Decoder และคัดลอกรายงาน', icon: 'activity' },
            { id: 'about', title: 'About HANAC-X', desc: 'สถาปัตยกรรมระบบเสียง, ส่งออก/นำเข้า JSON Config และล้างรูปภาพที่อัปโหลด', icon: 'cpu' }
        ];

        function renderSettingsTab() {
            if (!state.settingsSubPage) {
                return `
                    <div class="flex flex-col gap-4">
                        <div class="aura-card p-5">
                            <div class="flex items-center gap-2 mb-1"><i data-lucide="globe" class="w-4 h-4"></i><h4 class="text-xs font-semibold">ภาษา / Language / 言語</h4></div>
                            <p class="text-xs mb-3" style="color: var(--text-secondary);">เลือกภาษาที่ใช้แสดงผลในแอป</p>
                            <div class="grid grid-cols-3 gap-2" translate="no">
                                ${[['th', 'ไทย'], ['en', 'English'], ['ja', '日本語']].map(([c, n]) => `<button onclick="setAppLanguage('${c}')" aria-pressed="${window.__LANG === c}" class="px-3 py-2.5 aura-ctrl micro-label font-semibold ${window.__LANG === c ? 'aura-accent-pill' : ''}" style="min-height:44px">${n}</button>`).join('')}
                            </div>
                        </div>

                        <div class="flex flex-col gap-2.5 hx-list-grid" style="--hx-min:26rem"> ${SETTINGS_CATEGORIES.map(cat => `
                                <div onclick="state.settingsSubPage = '${cat.id}'; renderApp();" class="aura-card p-4 flex items-center justify-between gap-3 cursor-pointer hover:opacity-100">
                                    <div class="flex items-center gap-3.5 min-w-0">
                                        <div class="w-11 h-11 aura-subsurface aura-ctrl flex items-center justify-center shrink-0">
                                            <i data-lucide="${cat.icon}" class="w-5 h-5"></i>
                                        </div>
                                        <div class="truncate">
                                            <h4 class="text-xs font-semibold truncate">${cat.title}</h4>
                                            <p class="micro-label truncate mt-0.5" style="color: var(--text-secondary);">${cat.desc}</p>
                                        </div>
                                    </div>
                                    <i data-lucide="chevron-right" class="w-4 h-4 opacity-55 shrink-0"></i>
                                </div>
                            `).join('')}
                        </div>
                    </div>
                `;
            }

            const activeCat = SETTINGS_CATEGORIES.find(c => c.id === state.settingsSubPage);
            return `
                <div class="flex flex-col gap-4">
                    <div class="flex items-center gap-3">
                        <button onclick="state.settingsSubPage = null; renderApp();" class="w-10 h-10 aura-ctrl aura-card flex items-center justify-center shrink-0">
                            <i data-lucide="arrow-left" class="w-5 h-5"></i>
                        </button>
                        <div>
                            <h3 class="text-sm font-semibold">${activeCat?.title || 'Settings'}</h3>
                            <p class="micro-label" style="color: var(--text-secondary);">${activeCat?.desc || ''}</p>
                        </div>
                    </div>

                    ${state.settingsSubPage === 'audio' ? renderSettingsAudioPanel()
                      : state.settingsSubPage === 'visuals' ? renderSettingsVisualsPanel()
                      : state.settingsSubPage === 'matrix' ? renderSettingsMatrixPanel()
                      : state.settingsSubPage === 'audit' ? renderSettingsAuditPanel()
                      : renderSettingsAboutPanel()}
                </div>
            `;
        }

        function renderSettingsAudioPanel() {
            return `
                <div class="aura-card p-5 flex flex-col gap-4">
                    <div class="flex flex-wrap items-center justify-between gap-2 pt-3 border-t" style="border-color: var(--border-hairline);">
                        <div>
                            <span class="text-xs font-semibold block">Target Sample Rate</span>
                            <span class="micro-label" style="color: var(--text-secondary);">ความละเอียดการประมวลผล Float32 Stereo</span>
                        </div>
                        <div class="flex gap-1">
                            ${[48000, 96000, 192000].map(sr => `
                                <button onclick="state.system.sampleRateTarget = ${sr}; updateHeaderVisualIndicators(); renderApp();" class="px-3 py-1.5 aura-ctrl tnum micro-label font-semibold ${state.system.sampleRateTarget === sr ? 'aura-accent-pill' : 'aura-subsurface'}">
                                    ${sr / 1000} kHz
                                </button>
                            `).join('')}
                        </div>
                    </div>

                    <div class="flex flex-wrap items-center justify-between gap-2 pt-3 border-t" style="border-color: var(--border-hairline);">
                        <div>
                            <span class="text-xs font-semibold block">Float32 Queue Buffer Size</span>
                            <span class="micro-label" style="color: var(--text-secondary);">ขนาดคิวข้อมูลเสียงก่อนเข้า DSP Worker</span>
                        </div>
                        <div class="flex gap-1">
                            ${[128, 256, 512, 1024].map(sz => `
                                <button onclick="state.system.bufferQueueSize = ${sz}; renderApp();" class="px-2.5 py-1.5 aura-ctrl tnum micro-label font-semibold ${state.system.bufferQueueSize === sz ? 'aura-accent-pill' : 'aura-subsurface'}">
                                    ${sz}
                                </button>
                            `).join('')}
                        </div>
                    </div>

                    <div class="flex items-center justify-between pt-3 border-t" style="border-color: var(--border-hairline);">
                        <div>
                            <span class="text-xs font-semibold block">แสดงแนวคิดเพิ่มเติม (Show Concept Controls)</span>
                            <span class="micro-label" style="color: var(--text-secondary);">เปิดแสดงฟีเจอร์สถานะ "แนวคิด" ในหน้า Spatial &amp; Room</span>
                        </div>
                        <button onclick="state.showConceptControls = !state.showConceptControls; renderApp();" class="px-3 py-1.5 aura-ctrl tnum micro-label font-semibold ${state.showConceptControls ? 'aura-accent-pill' : 'aura-subsurface'}">
                            ${state.showConceptControls ? 'ENABLED' : 'HIDDEN'}
                        </button>
                    </div>

                    <div class="flex items-center justify-between pt-3 border-t" style="border-color: var(--border-hairline);">
                        <div>
                            <span class="text-xs font-semibold block">ปลดล็อกพารามิเตอร์ "ต้องยืนยัน" (Unverified Runtime)</span>
                            <span class="micro-label" style="color: var(--text-secondary);">อนุญาตให้ปรับค่า Stage และ Depth ที่ยังไม่ผ่านการยืนยัน Runtime</span>
                        </div>
                        <button onclick="state.unlockUnverifiedParams = !state.unlockUnverifiedParams; renderApp();" class="px-3 py-1.5 aura-ctrl tnum micro-label font-semibold ${state.unlockUnverifiedParams ? 'aura-accent-pill' : 'aura-subsurface'}">
                            ${state.unlockUnverifiedParams ? 'UNLOCKED' : 'LOCKED'}
                        </button>
                    </div>
                </div>
                ${window.hxNativeUI ? window.hxNativeUI.panelHtml() : ''}
            `;
        }

        function renderSettingsVisualsPanel() {
            return `
                <div class="flex flex-col gap-4">
                    <!-- 5 Material Themes live mini-previews, circular-reveal switching, accent chips) -->
                    <div class="aura-card p-5 flex flex-col gap-4" id="hx-theme-card">
                        <span class="text-xs font-semibold block">${bsT('ธีมวัสดุตัวเครื่อง (5 Material Themes)', 'Material themes (5)', 'マテリアルテーマ（5種）')}</span>
                        <span class="micro-label" style="color: var(--text-secondary);">${bsT('แตะเพื่อเปลี่ยน — ธีมใหม่จะแผ่ขยายเป็นวงกลมจากจุดที่แตะ', 'Tap to switch — the new theme ripples out from your finger', 'タップで切り替え。タップ位置から波紋のように広がります')}</span>
                        <div class="h79-th-grid" role="group">
                            ${THEME_LIST.map(t => { const P = H79_PREV[t.id] || H79_PREV.oled; return `
                                <button type="button" onclick="setTheme('${t.id}')" class="h79-th" aria-pressed="${state.theme === t.id}" style="--tb:${P.bg};--ts:${P.surf};--tt:${P.txt};--ta:${P.acc};--tl:${P.line};">
                                    <span class="h79-th-prev" aria-hidden="true"><i class="h79-p-bar"></i><i class="h79-p-card"></i><i class="h79-p-card s"></i><i class="h79-p-nav"><b></b><b></b><b></b></i></span>
                                    <span class="h79-th-name">${t.name}</span>
                                    <span class="h79-th-chk" aria-hidden="true"></span>
                                </button>`; }).join('')}
                        </div>

                        <!-- Custom Accent Color & Dot-Matrix Toggle -->
                        <div class="pt-3 border-t flex flex-col gap-3" style="border-color: var(--border-hairline);">
                            <div class="flex items-center justify-between gap-2">
                                <div class="min-w-0">
                                    <span class="text-xs font-medium block">${bsT('สีเน้นอิสระ (Custom Accent)', 'Custom accent', 'アクセントカラー')}</span>
                                    <span class="tnum micro-label" id="h79-acc-val" style="color: var(--text-secondary);">${state.customAccent || 'Theme Default'}</span>
                                </div>
                                <button type="button" id="h79-acc-reset" onclick="h79Accent('')" class="px-2.5 py-1 aura-ctrl aura-subsurface tnum micro-label" style="${state.customAccent ? '' : 'display:none'}">Reset Accent</button>
                            </div>
                            <div class="h79-acc-dots" role="group" aria-label="Accent">
                                <button type="button" class="h79-dot none" data-c="" aria-pressed="${!state.customAccent}" aria-label="Theme default" onclick="h79Accent('')"></button>
                                ${H79_ACCENTS.map(c => `<button type="button" class="h79-dot" data-c="${c}" style="--c:${c};" aria-pressed="${(state.customAccent || '').toLowerCase() === c}" aria-label="${c}" onclick="h79Accent('${c}')"></button>`).join('')}
                                <label class="h79-dot pick" aria-label="Custom colour" aria-pressed="${!!state.customAccent && !H79_ACCENTS.includes((state.customAccent || '').toLowerCase())}"><input type="color" value="${state.customAccent || '#ff4d00'}" oninput="h79Accent(this.value)"></label>
                            </div>
                            <div class="flex items-center justify-between gap-3 pt-3 border-t" style="border-color: var(--border-hairline);">
                                <div class="min-w-0">
                                    <span class="text-xs font-medium block">Dot-Matrix Grid</span>
                                    <span class="micro-label" style="color: var(--text-secondary);">${bsT('ลายจุดบนพื้นหลัง', 'Dotted texture on the background', '背景のドット模様')}</span>
                                </div>
                                <button onclick="state.dotGridEnabled = !state.dotGridEnabled; applyThemeTokens(); renderApp();" class="px-3 py-1.5 aura-ctrl tnum micro-label font-semibold ${state.dotGridEnabled || state.theme === 'nothing' ? 'aura-accent-pill' : 'aura-subsurface'}">
                                    ${state.dotGridEnabled || state.theme === 'nothing' ? 'ON' : 'OFF'}
                                </button>
                            </div>
                        </div>
                    </div>

                    ${typeof renderUiLookControls === 'function' ? renderUiLookControls() : ''}

                    <!-- Custom Background / Wallpaper Image Upload -->
                    <div class="aura-card p-5 flex flex-col gap-3.5">
                        <div class="flex flex-wrap items-center justify-between gap-2">
                            <div>
                                <span class="text-xs font-semibold block">2. นำเข้าภาพพื้นหลัง / วอลเปเปอร์ (Custom Background)</span>
                                <span class="micro-label" style="color: var(--text-secondary);">อัปโหลดรูปภาพจากเครื่องของคุณพร้อมปรับความชัดและความเบลอ</span>
                            </div>
                            <div class="flex items-center gap-1.5">
                                <button onclick="triggerUploadWallpaper()" class="px-3.5 py-2 aura-ctrl aura-accent-pill text-xs font-semibold flex items-center gap-1.5">
                                    <i data-lucide="image-plus" class="w-3.5 h-3.5"></i>
                                    <span>เลือกรูปภาพ</span>
                                </button>
                                ${state.wallpaperUrl ? `<button onclick="clearWallpaper()" class="px-3 py-2 aura-ctrl aura-subsurface text-xs">ลบภาพ</button>` : ''}
                            </div>
                        </div>

                        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                            <div class="flex flex-col gap-1">
                                <div class="flex justify-between tnum micro-label">
                                    <span>Opacity (ความชัดภาพ)</span>
                                    <span>${state.wallpaperOpacity}%</span>
                                </div>
                                <input type="range" min="5" max="100" value="${state.wallpaperOpacity}" oninput="state.wallpaperOpacity = parseInt(this.value); applyWallpaperStyles(); var l=this.previousElementSibling&&this.previousElementSibling.lastElementChild; if(l) l.textContent=this.value+'%';" class="hx-slider w-full">
                            </div>
                            <div class="flex flex-col gap-1">
                                <div class="flex justify-between tnum micro-label">
                                    <span>Glass Blur (ความเบลอ)</span>
                                    <span>${state.wallpaperBlur}px</span>
                                </div>
                                <input type="range" min="0" max="30" value="${state.wallpaperBlur}" oninput="state.wallpaperBlur = parseInt(this.value); applyWallpaperStyles(); var l=this.previousElementSibling&&this.previousElementSibling.lastElementChild; if(l) l.textContent=this.value+'px';" class="hx-slider w-full">
                            </div>
                            <div class="flex flex-col gap-1">
                                <div class="flex justify-between tnum micro-label">
                                    <span>Dark Tint (ความเข้มพื้น)</span>
                                    <span>${state.wallpaperTint}%</span>
                                </div>
                                <input type="range" min="0" max="85" value="${state.wallpaperTint}" oninput="state.wallpaperTint = parseInt(this.value); applyWallpaperStyles(); var l=this.previousElementSibling&&this.previousElementSibling.lastElementChild; if(l) l.textContent=this.value+'%';" class="hx-slider w-full">
                            </div>
                        </div>
                    </div>

                    <!-- Custom Cover Art & Header Brand Logo Upload -->
                    <div class="aura-card p-5 grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div class="p-3.5 aura-subsurface flex items-center justify-between gap-2">
                            <div>
                                <span class="text-xs font-semibold block">รูปปกเพลง (Album Cover Art)</span>
                                <span class="micro-label" style="color: var(--text-secondary);">อ่านปกจากไฟล์เพลงอัตโนมัติ • แตะรูปปกเพื่อยืนยันก่อนเปลี่ยน</span>
                            </div>
                        </div>

                        <div class="p-3.5 aura-subsurface flex items-center justify-between gap-2">
                            <div>
                                <span class="text-xs font-semibold block">ไอคอนแบรนด์ (Header Avatar)</span>
                                <span class="micro-label" style="color: var(--text-secondary);">เปลี่ยนรูปโลโก้มุมซ้ายบน</span>
                            </div>
                            <button onclick="triggerUploadHeaderAvatar()" class="px-3 py-2 aura-ctrl aura-card text-xs font-semibold shrink-0">อัปโหลดไอคอน</button>
                        </div>
                    </div>
                </div>
            `;
        }

        function renderSettingsMatrixPanel() {
            return `
                <div class="aura-card p-5 flex flex-col gap-3">
                    <div class="flex flex-wrap gap-1.5 pb-2 border-b" style="border-color: var(--border-hairline);">
                        ${Object.entries(PR116_STATUS_META).map(([, m]) => `
                            <span class="tnum micro-label px-2 py-1 aura-ctrl ${m.badgeClass}">${m.label}: ${m.desc}</span>
                        `).join('')}
                    </div>

                    <div class="flex flex-col gap-2">
                        ${PR116_MATRIX_ITEMS.map(item => `
                            <div class="p-3 aura-subsurface flex items-center justify-between gap-3">
                                <div class="min-w-0">
                                    <span class="tnum micro-label uppercase" style="color: var(--text-muted);">${item.group}</span>
                                    <h4 class="text-xs font-semibold truncate">${item.name}</h4>
                                    <p class="tnum micro-label truncate" style="color: var(--text-secondary);">${item.hook}</p>
                                </div>
                                <div class="shrink-0">${statusBadgeHtml(item.status)}</div>
                            </div>
                        `).join('')}
                    </div>
                </div>
            `;
        }


        function renderSettingsAuditPanel() {
            return `
                <div class="flex flex-col gap-3" id="hx-audio-audit">
                    <div class="aura-card p-4 flex flex-col gap-3">
                        <div><h4 class="text-xs font-semibold">AUDIO SYSTEM INTELLIGENCE</h4><p class="micro-label mt-1" style="color:var(--text-secondary)">Runtime trace · Read only · No PCM recording</p></div>
                        <p class="micro-label" style="color:var(--text-secondary)">ตรวจ Web Audio, Native Bridge, Oboe snapshot และประวัติคำสั่ง Pause / Stop / Audio Focus โดยไม่เปลี่ยนการเล่นเสียง</p>
                        <div class="grid grid-cols-2 gap-2">
                            <button onclick="hxRunAudioSystemAudit()" class="py-3 aura-ctrl aura-accent-pill text-xs font-semibold">ตรวจสอบตอนนี้</button>
                            <button onclick="hxCopyAudioSystemAudit()" class="py-3 aura-ctrl aura-subsurface text-xs font-semibold">คัดลอกรายงาน</button>
                        </div>
                        <div id="hx-audit-summary" class="aura-subsurface p-3 micro-label" aria-live="polite">ยังไม่มีผลตรวจ — กดตรวจสอบตอนนี้</div>
                    </div>
                    <div class="aura-card p-4 flex flex-col gap-2"><h4 class="text-xs font-semibold">SYSTEM CHECKS</h4><div id="hx-audit-checks" class="flex flex-col gap-2">รอเริ่มตรวจสอบ</div></div>
                    <div class="aura-card p-4 flex flex-col gap-2"><h4 class="text-xs font-semibold">EVENT TRACE · ล่าสุด 160 เหตุการณ์</h4><pre id="hx-audit-events" class="aura-subsurface p-3 micro-label whitespace-pre-wrap break-words" style="max-height:18rem;overflow:auto">ยังไม่มีข้อมูล</pre></div>
                    <div class="aura-card p-4 flex flex-col gap-2"><h4 class="text-xs font-semibold">FULL REPORT</h4><pre id="hx-audit-report" class="aura-subsurface p-3 micro-label whitespace-pre-wrap break-words" style="max-height:24rem;overflow:auto">กดตรวจสอบเพื่อสร้างรายงาน</pre><p class="micro-label" style="color:var(--text-muted)">Runtime-only: ไม่สามารถสแกน source code ทั้ง APK หรือยืนยันเสียงออกลำโพงจริงได้</p></div>
                </div>`;
        }

        window.hxRunAudioSystemAudit = function () {
            var checks = [], native = window.HanacNative || null, nr = null, ns = null, audio = null, ctx = null;
            var add = function(name,status,detail){checks.push({name:name,status:status,detail:detail||''});};
            try { if(typeof hxAudio !== 'undefined'){audio=hxAudio.audioEl||null;ctx=hxAudio.ctx||null;} } catch(_){}
            add('Web Audio context',ctx?(ctx.state==='running'||ctx.state==='suspended'?'PASS':'NEEDS FIX'):'NOT TESTED',ctx?'state='+ctx.state+', rate='+ctx.sampleRate:'hxAudio.ctx unavailable');
            add('HTML / native facade',audio?'PASS':'NOT TESTED',audio?'paused='+!!audio.paused+', time='+Number(audio.currentTime||0).toFixed(2):'hxAudio.audioEl unavailable');
            add('Native bridge',native&&native.available?'PASS':'NOT TESTED',native?'bridge version='+native.version:'HanacNative unavailable');
            if(native&&typeof native.status==='function'){
                try{
                    ns=native.status();
                    if(ns.mode==='NATIVE'){
                        add('Native playback state',ns.error?'NEEDS FIX':'PASS','mode=NATIVE, playing='+!!ns.playing+', error='+(ns.error||'none'));
                    }else{
                        add('Native playback state','NOT TESTED','Native path inactive; current mode='+ns.mode);
                    }
                }catch(x){add('Native playback state','NEEDS FIX',String(x));}
            }else add('Native playback state','NOT TESTED','status API unavailable');
            if(native&&typeof native.auditReport==='function'){
                try{
                    nr=native.auditReport();
                    var eventCount=nr&&Array.isArray(nr.events)?nr.events.length:0;
                    add('Android event trace',eventCount>0?'PASS':'NOT TESTED',eventCount>0?eventCount+' events':'0 events — no Android events captured in this session');
                }catch(x){add('Android event trace','NEEDS FIX',String(x));}
            }else add('Android event trace','NOT TESTED','Requires APK bridge v6');
            var failed=checks.filter(function(x){return x.status==='NEEDS FIX';}).length, tested=checks.filter(function(x){return x.status!=='NOT TESTED';}).length;
            var notTested=checks.filter(function(x){return x.status==='NOT TESTED';}).length;
            var overall=failed?'NEEDS FIX':(notTested?'PARTIAL — some layers not observable':'PASS');
            var report={product:'HANAC-X Audio System Intelligence Audit',generatedAt:new Date().toISOString(),overall:overall,checks:checks,webRuntime:{url:location.href,visibility:document.visibilityState,userAgent:navigator.userAgent,audio:audio?{paused:!!audio.paused,ended:!!audio.ended,currentTime:Number(audio.currentTime||0),readyState:audio.readyState,networkState:audio.networkState}:null,audioContext:ctx?{state:ctx.state,sampleRate:ctx.sampleRate}:null},nativeStatus:ns,androidTrace:nr,limitations:['Runtime-only inspection; APK cannot read all packaged source files.','No raw PCM/audio is recorded.','PASS means observable API/state, not proof of audible output or device-level quality.']};
            window.__HX_AUDIO_AUDIT_REPORT=report;
            var esc=function(v){return String(v).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];});};
            var summary=document.getElementById('hx-audit-summary'),list=document.getElementById('hx-audit-checks'),ev=document.getElementById('hx-audit-events'),full=document.getElementById('hx-audit-report');
            if(summary)summary.textContent='ผลรวม: '+overall+' · ตรวจได้ '+tested+'/'+checks.length+' ชั้น · '+new Date().toLocaleString();
            if(list)list.innerHTML=checks.map(function(x){return '<div class="aura-subsurface p-3 flex items-start justify-between gap-2"><div class="min-w-0"><strong class="text-xs">'+esc(x.name)+'</strong><p class="micro-label mt-1" style="color:var(--text-secondary)">'+esc(x.detail)+'</p></div><span class="tnum micro-label shrink-0">'+esc(x.status)+'</span></div>';}).join('');
            if(ev)ev.textContent=nr&&nr.events?nr.events.slice(-40).map(function(x){return new Date(x.timeMs).toISOString()+' '+x.event+' '+x.detail+' mode='+x.mode+' playing='+x.playing;}).join('\\n'):'No Android event trace available';
            if(full)full.textContent=JSON.stringify(report,null,2);
            return report;
        };
        window.hxCopyAudioSystemAudit = function () {
            var report=window.__HX_AUDIO_AUDIT_REPORT||window.hxRunAudioSystemAudit(), value=JSON.stringify(report,null,2);
            var fallback=function(){var el=document.createElement('textarea');el.value=value;el.style.position='fixed';el.style.opacity='0';document.body.appendChild(el);el.select();try{document.execCommand('copy');alert('คัดลอกรายงานแล้ว');}catch(_){alert('คัดลอกไม่สำเร็จ');}el.remove();};
            if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(value).then(function(){alert('คัดลอกรายงานแล้ว');}).catch(fallback);else fallback();
        };

        function renderSettingsAboutPanel() {
            return `
                <div class="aura-card p-5 flex flex-col gap-3.5">
                    <div class="p-4 aura-subsurface flex flex-col gap-2 tnum micro-label">
                        <div class="flex justify-between py-1 border-b" style="border-color: var(--border-hairline);">
                            <span style="color: var(--text-secondary);">System Core</span>
                            <span class="font-semibold">AURA OS // HANAC-X</span>
                        </div>
                        <div class="flex justify-between py-1 border-b" style="border-color: var(--border-hairline);">
                            <span style="color: var(--text-secondary);">Input Pipeline</span>
                            <span class="font-semibold">PCM → Float32 Stereo → Queue → DSP Worker</span>
                        </div>
                        <div class="flex justify-between py-1 border-b" style="border-color: var(--border-hairline);">
                            <span style="color: var(--text-secondary);">Advanced Chain</span>
                            <span class="font-semibold">Mud Cut + 10-Band EQ + Dynamic De-esser</span>
                        </div>
                        <div class="flex justify-between py-1 border-b" style="border-color: var(--border-hairline);">
                            <span style="color: var(--text-secondary);">Room Reverb Model</span>
                            <span class="font-semibold">Procedural hall IR (true-stereo convolution)</span>
                        </div>
                        <div class="flex justify-between py-1">
                            <span style="color: var(--text-secondary);">Parallel Observer</span>
                            <span class="font-semibold">8-Metric Neural Telemetry (Non-PCM)</span>
                        </div>
                    </div>

                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <button onclick="openPresetJsonModal()" class="py-3 aura-ctrl aura-accent-pill text-xs font-semibold flex items-center justify-center gap-2">
                            <i data-lucide="file-code" class="w-4 h-4"></i>
                            <span>AutoEQ / JSON Config</span>
                        </button>
                        <button onclick="resetCustomVisuals()" class="py-3 aura-ctrl aura-subsurface text-xs font-medium text-red-400 flex items-center justify-center gap-2">
                            <i data-lucide="rotate-ccw" class="w-4 h-4"></i>
                            <span>ล้างรูปภาพที่อัปโหลดทั้งหมด</span>
                        </button>
                    </div>
                </div>
            `;
        }

        function renderIntegrationSystemsView() {
            const d = state.dsp;
            const cap = state.captureRuntime;
            const ai = state.audioIntelligence;
            const capLabel = cap.active
                ? (cap.mode === 'tab' ? 'TAB AUDIO LIVE' : 'MIC LIVE')
                : (cap.status === 'error' ? 'CAPTURE ERROR' : 'CAPTURE OFF');
            const captureHelp = cap.error ? escHtml(cap.error) : (cap.active
                ? `รับสัญญาณ ${cap.sampleRate || hxAudio.ctx?.sampleRate || '—'} Hz • ${cap.channels || 2} ch`
                : 'ต้องอนุญาตจากเบราว์เซอร์เมื่อกดเริ่ม และจะไม่เริ่มเอง');
            return `
                <div class="flex flex-col gap-3.5" id="hx-integration-workspace">
                    <div class="aura-card p-4 flex flex-col gap-1.5">
                        <div class="flex items-center justify-between gap-2">
                            <span class="text-xs font-semibold">HANAC-X Runtime Integration</span>
                            <span class="tnum micro-label px-2 py-1 aura-ctrl aura-accent-soft">SINGLE hxAudio CONTEXT</span>
                        </div>
                        <p class="micro-label" style="color:var(--text-secondary)">ผสานส่วนที่ทำงานใน Web Audio ได้เข้ากับสายเดิม ส่วน Android / C++ / WASM ที่ยังไม่ได้โหลดจะแสดงเป็นสถานะรอ backend เท่านั้น</p>
                        <div class="p-2.5 aura-subsurface tnum micro-label" aria-label="แผนผังเส้นทางเสียง">
                            <div class="flex flex-wrap items-center gap-1.5">
                                <span>Source</span><span aria-hidden="true">→</span><span>sourceBus</span><span aria-hidden="true">→</span><span>DSP / Bypass Split</span><span aria-hidden="true">→</span><span>Existing DSP</span><span aria-hidden="true">→</span><strong>Integration Bus</strong><span aria-hidden="true">→</span><span>Limiter</span>
                            </div>
                            <p class="mt-1" style="color:var(--text-muted)">Bypass: inputGain → bypassGain → monitorGain (ข้าม DSP และ Integration Bus)</p>
                        </div>
                    </div>

                    <details class="aura-card p-4 flex flex-col gap-3">
                        <summary class="hx-integration-summary cursor-pointer list-none flex items-center justify-between gap-3 min-h-11" aria-label="เปิดหรือพับ Android Playback Capture และ Native Oboe">
                            <span class="min-w-0"><strong class="block text-xs">02 · Android Playback Capture + Oboe</strong><span class="micro-label" style="color:var(--text-secondary)">MediaProjection → AudioRecord → JNI → C++ DSP Worker</span></span>
                            <span class="tnum micro-label px-2 py-1 aura-ctrl aura-subsurface">${(window.AURA_CAPTURE && typeof window.AURA_CAPTURE.startCapture === 'function' && typeof window.AURA_CAPTURE.getCaptureStatus === 'function') ? 'NATIVE BRIDGE DETECTED' : 'NATIVE BRIDGE MISSING'}</span>
                        </summary>
                        <div class="flex flex-col gap-2.5 pt-2">
                            <p class="micro-label" style="color:var(--text-secondary)">พบซอร์ส Android Oboe/JNI และ Playback Capture อยู่ใน HANAC-X repository แล้ว แต่หน้า HTML นี้จะเรียกใช้ได้ต่อเมื่อ APK inject <code>window.AURA_CAPTURE</code> ที่มี startCapture / stopCapture / getCaptureStatus ครบ การมีไฟล์ .so ใน APK อย่างเดียวไม่พอ หากไม่พบ bridge นี้ สาเหตุคือ Native JS host ยังไม่ register หรือใช้ Activity/Plugin คนละชุด</p>
                            <label class="hx-integration-control-label text-xs"><input type="checkbox" ${d.nativePlaybackCaptureRequested ? 'checked' : ''} onchange="updateDspParam('nativePlaybackCaptureRequested', this.checked)" aria-label="บันทึกความต้องการใช้ Android Playback Capture">ต้องการใช้ Android Playback Capture</label>
                            <label class="hx-integration-control-label text-xs"><input type="checkbox" ${d.nativeOboeBackendRequested ? 'checked' : ''} onchange="updateDspParam('nativeOboeBackendRequested', this.checked)" aria-label="บันทึกความต้องการใช้ Native Oboe Backend">เลือก Native Oboe Backend เมื่อ APK เชื่อมต่อ</label>
                            <div class="aura-subsurface p-3 flex flex-col gap-1"><span class="tnum micro-label font-semibold">NATIVE STATUS</span><span class="text-xs">${(window.AURA_CAPTURE && typeof window.AURA_CAPTURE.startCapture === 'function' && typeof window.AURA_CAPTURE.getCaptureStatus === 'function') ? 'พบ Native Capture Bridge — รอผู้ใช้อนุญาตและเริ่ม capture' : 'ไม่พบ window.AURA_CAPTURE — APK bridge ยังไม่เชื่อมกับ UI'}</span><span class="micro-label" style="color:var(--text-muted)">การพบ bridge ยังไม่ใช่การยืนยันว่า MediaProjection ได้รับอนุญาตหรือกำลังรับ PCM; ตรวจสถานะจริงหลังผู้ใช้กดเปิด</span></div>
                        </div>
                    </details>

                    <details class="aura-card p-4 flex flex-col gap-3">
                        <summary class="hx-integration-summary cursor-pointer list-none flex items-center justify-between gap-3 min-h-11" aria-label="เปิดหรือพับ WASM Worker และ Plugin Runtime">
                            <span class="min-w-0"><strong class="block text-xs">03 · WASM / Worker / Plugin Runtime</strong><span class="micro-label" style="color:var(--text-secondary)">Bounded PCM bridge · fixed buffer pool · plugin host</span></span>
                            <span class="tnum micro-label px-2 py-1 aura-ctrl aura-subsurface">${(window.AURA_BACKEND && typeof window.AURA_BACKEND.startWasmCapture === 'function' && typeof window.AURA_BACKEND.setMode === 'function') ? (window.AURA_BACKEND.standalone ? 'WORKER FALLBACK (JS)' : 'WASM ADAPTER DETECTED') : 'WASM ADAPTER MISSING'}</span>
                        </summary>
                        <div class="flex flex-col gap-2.5 pt-2">
                            <p class="micro-label" style="color:var(--text-secondary)">พบ source ของ HanacxWasmDspBridge, hanacx-dsp-worker.js และ C++ WASM API ใน HANAC-X แล้ว แต่ไฟล์ hanacx-dsp.js / .wasm เป็น build artifact ที่ต้องสร้างด้วย Emscripten และวางในตำแหน่งที่ worker โหลดได้ อีกทั้ง UI นี้เรียก window.AURA_BACKEND (setMode / startWasmCapture) ขณะที่ repo ส่งออกเป็น ES modules จึงต้องมี adapter script เชื่อมสอง API ก่อน จึงจะขึ้น READY ได้; WASM DSP ปัจจุบันรับ PCM 48 kHz เท่านั้น</p>
                            <label class="hx-integration-control-label text-xs"><input type="checkbox" ${d.pluginRuntimeRequested ? 'checked' : ''} onchange="updateDspParam('pluginRuntimeRequested', this.checked)" aria-label="บันทึกความต้องการใช้ Plugin Runtime">ต้องการเปิด Plugin Runtime เมื่อ host พร้อม</label>
                            <label class="hx-integration-control-label text-xs"><input type="checkbox" ${d.pluginNeuralPermissionRequested ? 'checked' : ''} onchange="updateDspParam('pluginNeuralPermissionRequested', this.checked)" aria-label="บันทึกคำขอสิทธิ์อ่าน Neural Context">ขอสิทธิ์ Neural Context สำหรับ Plugin</label>
                            <div class="aura-subsurface p-3 flex flex-col gap-1"><span class="tnum micro-label font-semibold">PERMISSION GATE</span><span class="text-xs">Request ≠ Grant</span><span class="micro-label" style="color:var(--text-muted)">การติ๊ก checkbox ไม่ได้ให้สิทธิ์จริง; native host ต้องตรวจ manifest และตอบผล grant แยกต่างหาก</span></div>
                        </div>
                    </details>

                    <details class="aura-card p-4 flex flex-col gap-3" open>
                        <summary class="hx-integration-summary cursor-pointer list-none flex items-center justify-between gap-3 min-h-11" aria-label="เปิดหรือพับ Neural Shadow Observer">
                            <span class="min-w-0"><strong class="block text-xs">04 · Neural Shadow Observer</strong><span class="micro-label" style="color:var(--text-secondary)">JO / AMMC / WED-VLP · read-only analysis</span></span>
                            <span class="tnum micro-label px-2 py-1 aura-ctrl aura-subsurface">WASM PENDING</span>
                        </summary>
                        <div class="flex flex-col gap-2.5 pt-2">
                            <label class="hx-integration-control-label text-xs"><input type="checkbox" ${d.neuralShadowTelemetryEnabled ? 'checked' : ''} onchange="updateDspParam('neuralShadowTelemetryEnabled', this.checked)" aria-label="แสดงสถานะ Neural Shadow Observer">แสดงแผง Neural Shadow และสถานะโมดูล</label>
                            <div id="hx-neural-shadow-panel" class="flex flex-col gap-2.5 ${d.neuralShadowTelemetryEnabled ? '' : 'hidden'}">
                            <p class="micro-label" style="color:var(--text-secondary)">คง Neural Observer เดิม 8 metrics ไว้ และแสดงสถานะ JO / AMMC / WED-VLP / stereo Shadow Core จาก repo; HTML นี้ยังไม่มี WASM neural worker จึงไม่ส่งผลต่อ PCM หรือ DSP</p>
                            <div class="grid grid-cols-2 gap-2">
                                <div class="aura-subsurface p-3"><span class="micro-label block" style="color:var(--text-muted)">EXISTING HEURISTIC</span><strong class="text-xs">8-metric Web Observer</strong><span class="micro-label block" style="color:var(--text-secondary)">คำนวณจาก Web Audio FFT/RMS</span></div>
                                <div class="aura-subsurface p-3"><span class="micro-label block" style="color:var(--text-muted)">HANAC-X SHADOW</span><strong class="text-xs">Native / WASM Worker</strong><span class="micro-label block" style="color:var(--text-secondary)">ยังไม่โหลดใน HTML</span></div>
                            </div>
                            </div>
                        </div>
                    </details>

                    <details class="aura-card p-4 flex flex-col gap-3" open>
                        <summary class="hx-integration-summary cursor-pointer list-none flex items-center justify-between gap-3 min-h-11" aria-label="เปิดหรือพับ Universal Sound Descriptor และ Stereo Analysis">
                            <span class="min-w-0"><strong class="block text-xs">05 · Audio Perception / USD / Stereo</strong><span class="micro-label" style="color:var(--text-secondary)">Web-side estimates · ไม่ใช่ C++ USD/GCC-PHAT module</span></span>
                            <span class="tnum micro-label px-2 py-1 aura-ctrl aura-accent-soft">WEB TELEMETRY</span>
                        </summary>
                        <div class="flex flex-col gap-2.5 pt-2">
                            <label class="hx-integration-control-label text-xs"><input type="checkbox" ${d.usdTelemetryEnabled ? 'checked' : ''} onchange="updateDspParam('usdTelemetryEnabled', this.checked)" aria-label="เปิดการแสดง Universal Sound Descriptor metrics">แสดง USD metrics</label>
                            <div id="hx-usd-metrics" class="grid grid-cols-2 sm:grid-cols-4 gap-2 ${d.usdTelemetryEnabled ? '' : 'hidden'}">
                                <div class="aura-subsurface p-2.5"><span class="micro-label block" style="color:var(--text-muted)">RMS</span><strong id="hx-usd-rms" class="tnum text-xs">${ai.rmsDbfs.toFixed(1)} dBFS</strong></div>
                                <div class="aura-subsurface p-2.5"><span class="micro-label block" style="color:var(--text-muted)">PEAK</span><strong id="hx-usd-peak" class="tnum text-xs">${ai.peakDbfs.toFixed(1)} dBFS</strong></div>
                                <div class="aura-subsurface p-2.5"><span class="micro-label block" style="color:var(--text-muted)">CREST</span><strong id="hx-usd-crest" class="tnum text-xs">${ai.crestDb.toFixed(1)} dB</strong></div>
                                <div class="aura-subsurface p-2.5"><span class="micro-label block" style="color:var(--text-muted)">ZERO CROSS</span><strong id="hx-usd-zcr" class="tnum text-xs">${(ai.zeroCrossingRate * 100).toFixed(1)}%</strong></div>
                                <div class="aura-subsurface p-2.5"><span class="micro-label block" style="color:var(--text-muted)">CENTROID</span><strong id="hx-usd-centroid" class="tnum text-xs">${Math.round(ai.centroidHz)} Hz</strong></div>
                                <div class="aura-subsurface p-2.5"><span class="micro-label block" style="color:var(--text-muted)">BANDWIDTH</span><strong id="hx-usd-bandwidth" class="tnum text-xs">${Math.round(ai.bandwidthHz)} Hz</strong></div>
                                <div class="aura-subsurface p-2.5"><span class="micro-label block" style="color:var(--text-muted)">ROLLOFF 85%</span><strong id="hx-usd-rolloff" class="tnum text-xs">${Math.round(ai.rolloffHz)} Hz</strong></div>
                                <div class="aura-subsurface p-2.5"><span class="micro-label block" style="color:var(--text-muted)">FLATNESS</span><strong id="hx-usd-flatness" class="tnum text-xs">${ai.flatness.toFixed(3)}</strong></div>
                            </div>
                            <label class="hx-integration-control-label text-xs"><input type="checkbox" ${d.stereoTelemetryEnabled ? 'checked' : ''} onchange="updateDspParam('stereoTelemetryEnabled', this.checked)" aria-label="เปิดการแสดง stereo correlation metrics">แสดง Stereo Delay / Correlation</label>
                            <div id="hx-stereo-metrics" class="grid grid-cols-2 sm:grid-cols-3 gap-2 ${d.stereoTelemetryEnabled ? '' : 'hidden'}">
                                <div class="aura-subsurface p-2.5"><span class="micro-label block" style="color:var(--text-muted)">EST. DELAY</span><strong id="hx-stereo-delay" class="tnum text-xs">${ai.stereoDelaySamples} samples / ${ai.stereoDelayMs.toFixed(3)} ms</strong></div>
                                <div class="aura-subsurface p-2.5"><span class="micro-label block" style="color:var(--text-muted)">CORRELATION</span><strong id="hx-stereo-corr" class="tnum text-xs">${ai.stereoCorrelation.toFixed(3)}</strong></div>
                                <div class="aura-subsurface p-2.5"><span class="micro-label block" style="color:var(--text-muted)">L/R BALANCE</span><strong id="hx-stereo-balance" class="tnum text-xs">${ai.stereoBalanceDb.toFixed(1)} dB</strong></div>
                            </div>
                            <p class="micro-label" style="color:var(--text-muted)">ค่าพวกนี้คำนวณจาก AnalyserNode ที่มีอยู่แล้วแบบประมาณค่า; ไม่ใช่ trained classifier, ไม่ใช่ GCC-PHAT และไม่ใช่ผลวัดตำแหน่งเสียงทางกายภาพ</p>
                        </div>
                    </details>

                    <details class="aura-card p-4 flex flex-col gap-3">
                        <summary class="hx-integration-summary cursor-pointer list-none flex items-center justify-between gap-3 min-h-11" aria-label="เปิดหรือพับ Advanced Runtime Diagnostics">
                            <span class="min-w-0"><strong class="block text-xs">06 · Runtime Diagnostics</strong><span class="micro-label" style="color:var(--text-secondary)">DSP timing · drops · AudioContext · capture lifecycle</span></span>
                            <span class="tnum micro-label px-2 py-1 aura-ctrl aura-subsurface">LOCAL METRICS</span>
                        </summary>
                        <div class="flex flex-col gap-2.5 pt-2">
                            <label class="hx-integration-control-label text-xs"><input type="checkbox" ${d.extendedDiagnosticsEnabled ? 'checked' : ''} onchange="updateDspParam('extendedDiagnosticsEnabled', this.checked)" aria-label="เปิดแผง runtime diagnostics">แสดง Runtime Diagnostics</label>
                            <div id="hx-runtime-diagnostics" class="grid grid-cols-2 sm:grid-cols-3 gap-2 ${d.extendedDiagnosticsEnabled ? '' : 'hidden'}">
                                <div class="aura-subsurface p-2.5"><span class="micro-label block" style="color:var(--text-muted)">AUDIO CONTEXT</span><strong id="hx-diag-context" class="text-xs">${hxAudio.ctx ? escHtml(hxAudio.ctx.state) : 'NOT CREATED'}</strong></div>
                                <div class="aura-subsurface p-2.5"><span class="micro-label block" style="color:var(--text-muted)">SAMPLE RATE</span><strong id="hx-diag-rate" class="tnum text-xs">${hxAudio.ctx?.sampleRate || '—'} Hz</strong></div>
                                <div class="aura-subsurface p-2.5"><span class="micro-label block" style="color:var(--text-muted)">DSP COST EST.</span><strong id="hx-diag-cost" class="tnum text-xs">${state.system.dspProcTimeMs.toFixed(2)} ms</strong></div>
                                <div class="aura-subsurface p-2.5"><span class="micro-label block" style="color:var(--text-muted)">DROP COUNTER</span><strong id="hx-diag-drops" class="tnum text-xs">${state.system.droppedBlocks}</strong></div>
                                <div class="aura-subsurface p-2.5"><span class="micro-label block" style="color:var(--text-muted)">DSP RELAY</span><strong id="hx-diag-bypass" class="tnum text-xs">${d.bypass || d.autoBypassTriggered ? 'BYPASS' : 'ACTIVE'}</strong></div>
                                <div class="aura-subsurface p-2.5"><span class="micro-label block" style="color:var(--text-muted)">CAPTURE TRACKS</span><strong id="hx-diag-tracks" class="tnum text-xs">${cap.active ? cap.channels : 0}</strong></div>
                            </div>
                            <p class="micro-label" style="color:var(--text-muted)">Drop/queue/worker timing จาก native repo ยังไม่ถูกเชื่อมกับ HTML; DROP COUNTER ด้านบนคือค่าจาก state.system ของไฟล์นี้</p>
                        </div>
                    </details>

                    <details class="aura-card p-4 flex flex-col gap-3">
                        <summary class="hx-integration-summary cursor-pointer list-none flex items-center justify-between gap-3 min-h-11" aria-label="เปิดหรือพับ Four Stem Inference status">
                            <span class="min-w-0"><strong class="block text-xs">07 · Four-Stem Separation Backend</strong><span class="micro-label" style="color:var(--text-secondary)">Vocals · Drums · Bass · Other</span></span>
                            <span class="tnum micro-label px-2 py-1 aura-ctrl aura-subsurface">MODEL NOT READY</span>
                        </summary>
                        <div class="flex flex-col gap-1.5 pt-2">
                            <p class="micro-label" style="color:var(--text-secondary)">คง Stem Mixer เดิมไว้เพื่อควบคุม Gain / Mute / Solo เท่านั้น; repo มี training และ research foundation แต่ยังไม่ใช่โมเดล real-music ที่ผ่านการรับรองและ deploy เป็น real-time separator</p>
                            <p class="text-xs">ไม่มีการแสดงผลว่ากำลังแยก Vocals / Drums / Bass / Other จริง จนกว่าจะมี model artifact, manifest, rights gate และ inference backend ที่ผ่านการทดสอบ</p>
                        </div>
                    </details>

                    <div class="aura-card p-3.5 flex flex-col gap-1">
                        <span class="tnum micro-label font-semibold">INTEGRATION SAFETY</span>
                        <p class="micro-label" style="color:var(--text-secondary)">Integration Bus เป็น pass-through unity gain ที่วางหลัง Room และก่อน Shared Limiter; Bypass branch ไม่ผ่าน Bus นี้. การต่อ native/WASM DSP จริงต้องใช้ host bundle ที่ตรงกับ protocol และ sample-rate contract ก่อนเปิดใช้งาน</p>
                    </div>
                </div>
            `;
        }

        function resetCustomVisuals() {
            state.wallpaperUrl = '';
            state.customCovers = {};
            state.headerAvatarUrl = '';
            state.customAccent = '';
            applyWallpaperStyles();
            applyThemeTokens();
            const img = document.getElementById('header-avatar-img');
            const fb = document.getElementById('header-avatar-fallback');
            if (img && fb) { img.classList.add('hidden'); fb.classList.remove('hidden'); }
            syncMiniPlayerCover();
            showToast('รีเซ็ตรูปภาพและการตกแต่งทั้งหมดแล้ว');
            renderApp();
        }

        function openPresetJsonModal() {
            const modal = document.getElementById('preset-json-modal');
            const ta = document.getElementById('preset-json-textarea');
            if (ta) ta.value = JSON.stringify({ preset: state.activePreset, graphLocked: !!state.graphLocked, dsp: state.dsp }, null, 2);
            if (modal) { modal.classList.remove('hidden'); modal.classList.add('flex'); }
        }

        function closePresetJsonModal() {
            const modal = document.getElementById('preset-json-modal');
            if (modal) { modal.classList.add('hidden'); modal.classList.remove('flex'); }
        }

        const PEQ_TYPES = ['peaking', 'lowshelf', 'highshelf', 'lowpass', 'highpass'];
        const NEW_DSP_RANGES = { browserCaptureGainDb: [-24, 6], exciterAmount: [0, 100], glueAmount: [0, 100], advRelease: [20, 400], airAmount: [0, 100], exFreq: [60, 200], exWarmth: [0, 100], glueAttack: [1, 100], glueRelease: [30, 1000], glueMix: [0, 100], glueSc: [20, 300], glueMakeup: [0, 12], limClip: [0, 100], mbAmount: [0, 100], bassMonoHz: [0, 250], mbLow: [-6, 6], mbMid: [-6, 6], mbHigh: [-6, 6], autoEqStrength: [0, 100], autoEqTilt: [-3, 1],
            vocalDrive: [0, 100], vocalWarmth: [0, 100], vocalMix: [0, 100], vocalLow: [100, 500], vocalHigh: [2000, 10000], dblAmount: [0, 100], dblTime: [8, 50], dblDepth: [0, 100], dblSpread: [0, 100] };
        function sanitizeDsp(src) {
            const out = {};
            if (!src || typeof src !== 'object') return out;
            const fin = v => typeof v === 'number' && Number.isFinite(v);
            Object.keys(src).forEach(k => {
                if (k === '__proto__' || k === 'constructor' || k === 'prototype') return;
                if (!Object.prototype.hasOwnProperty.call(state.dsp, k)) return;
                const v = src[k], cur = state.dsp[k];
                if (k === 'peqBands') {
                    if (!Array.isArray(v) || v.length < 1 || v.length > 32) return;
                    const bands = v.map((b, i) => (b && typeof b === 'object' && fin(b.fc) && fin(b.gain)) ? {
                        id: i + 1,
                        enabled: b.enabled !== false,
                        type: PEQ_TYPES.includes(b.type) ? b.type : 'peaking',
                        fc: Math.min(22000, Math.max(10, b.fc)),
                        gain: Math.min(24, Math.max(-24, b.gain)),
                        q: fin(b.q) ? Math.min(20, Math.max(0.1, b.q)) : 1.41
                    } : null);
                    if (bands.every(Boolean)) out.peqBands = bands;
                } else if (Array.isArray(cur)) {
                    if (Array.isArray(v) && v.length === cur.length && v.every(fin)) out[k] = v.slice();
                } else if (typeof cur === 'number') {
                    if (fin(v)) {
                        const range = NEW_DSP_RANGES[k];
                        out[k] = range ? Math.min(range[1], Math.max(range[0], v)) : v;
                    }
                } else if (typeof cur === 'boolean') {
                    if (typeof v === 'boolean') out[k] = v;
                }
            });
            return out;
        }

        function importPresetJsonFromModal() {
            try {
                const ta = document.getElementById('preset-json-textarea');
                const parsed = JSON.parse(ta.value);
                if (parsed && parsed.dsp) {
                    Object.assign(state.dsp, sanitizeDsp(parsed.dsp), { bypass: false, autoBypassTriggered: false });
                    state.activePreset = parsed.preset || 'Imported JSON';
                    if (typeof parsed.graphLocked === 'boolean') window.setGraphLock(parsed.graphLocked); // restore graph lock
                    hxAudio.syncDsp();
                    closePresetJsonModal();
                    showToast('นำเข้าการตั้งค่า Sound Lab JSON สำเร็จ');
                    renderApp();
                } else {
                    showToast('ไม่พบข้อมูล dsp ใน JSON');
                }
            } catch (_) {
                showToast('รูปแบบ JSON ไม่ถูกต้อง (หากเป็น AutoEQ ให้กดปุ่ม Import AutoEQ)');
            }
        }

        function copyPresetJsonFromModal() {
            const ta = document.getElementById('preset-json-textarea');
            if (ta) {
                ta.select();
                document.execCommand('copy');
                showToast('คัดลอกข้อมูลเรียบร้อยแล้ว');
            }
        }

        function loadAutoEqTemplate(type) {
            const ta = document.getElementById('preset-json-textarea');
            if (!ta) return;
            if (type === 'harman') {
                ta.value = [
                    'Preamp: -4.2 dB',
                    'Filter 1: ON PK Fc 31 Hz Gain 3.8 dB Q 1.4',
                    'Filter 2: ON PK Fc 62 Hz Gain 2.6 dB Q 1.4',
                    'Filter 3: ON PK Fc 125 Hz Gain -1.2 dB Q 1.4',
                    'Filter 4: ON PK Fc 250 Hz Gain -2.4 dB Q 1.4',
                    'Filter 5: ON PK Fc 500 Hz Gain 0.5 dB Q 1.4',
                    'Filter 6: ON PK Fc 1000 Hz Gain 1.4 dB Q 1.4',
                    'Filter 7: ON PK Fc 2000 Hz Gain 3.2 dB Q 1.4',
                    'Filter 8: ON PK Fc 4000 Hz Gain 2.4 dB Q 1.4',
                    'Filter 9: ON PK Fc 8000 Hz Gain -1.8 dB Q 1.4',
                    'Filter 10: ON PK Fc 16000 Hz Gain 1.5 dB Q 1.4'
                ].join('\n');
            } else {
                ta.value = [
                    'Preamp: -2.5 dB',
                    'Filter 1: ON PK Fc 31 Hz Gain 1.8 dB Q 1.4',
                    'Filter 2: ON PK Fc 62 Hz Gain 1.2 dB Q 1.4',
                    'Filter 3: ON PK Fc 125 Hz Gain -0.5 dB Q 1.4',
                    'Filter 4: ON PK Fc 250 Hz Gain -1.5 dB Q 1.4',
                    'Filter 5: ON PK Fc 500 Hz Gain 0.0 dB Q 1.4',
                    'Filter 6: ON PK Fc 1000 Hz Gain 0.8 dB Q 1.4',
                    'Filter 7: ON PK Fc 2000 Hz Gain 2.0 dB Q 1.4',
                    'Filter 8: ON PK Fc 4000 Hz Gain 1.5 dB Q 1.4',
                    'Filter 9: ON PK Fc 8000 Hz Gain -1.0 dB Q 1.4',
                    'Filter 10: ON PK Fc 16000 Hz Gain 0.8 dB Q 1.4'
                ].join('\n');
            }
            showToast(`โหลดเทมเพลต ${type === 'harman' ? 'Harman IE 2019' : 'IEF Neutral'} แล้ว — กด Import AutoEQ เพื่อใช้งาน`);
        }

        function exportEqualizerApoTxt() {
            const ta = document.getElementById('preset-json-textarea');
            if (!ta) return;
            const lines = [`Preamp: ${state.dsp.monitorGain.toFixed(1)} dB`];
            EQ10_FREQS.forEach((fc, idx) => {
                lines.push(`Filter ${idx + 1}: ON PK Fc ${fc} Hz Gain ${state.dsp.eq10[idx].toFixed(1)} dB Q 1.40`);
            });
            ta.value = lines.join('\n');
            showToast('สร้างโค้ด EqualizerAPO .txt เรียบร้อยแล้ว');
        }
