        /* ----------------------------------------------------------------------
 2. APPLICATION STATE
 ---------------------------------------------------------------------- */
        const state = {
            currentTab: 'library',     // 'library' | 'radio' | 'dsp' | 'settings'
            librarySubTab: 'songs',    // 'songs' | 'artists' | 'albums' | 'folders'
            isScanned: false,
            isScanning: false,
            searchQuery: '',

            // 5 Material Themes & Custom Visuals
            theme: 'oled',             // 'oled' | 'rams' | 'nothing' | 'amber' | 'eink'
            customAccent: '',
            dotGridEnabled: false,
            wallpaperUrl: '',
            wallpaperOpacity: 35,
            wallpaperBlur: 8,
            wallpaperTint: 50,
            headerAvatarUrl: '',
            customCovers: {},          // trackId -> objectURL
            persistedArtworkByTrackKey: {}, // stable metadata key -> cached artwork URL
            uploadingCoverTargetId: null,

            // Radio Floating Window State
            radioWindowOpen: false,
            radioWindowMinimized: false,

            // Sound Lab 6 Sub-Modes: 'quick' | 'tone' | 'vocal' | 'dynamics' | 'spatial' | 'neural'
            labMode: 'quick',
            eqBandCount: 10,           // 5 or 10
            showConceptControls: false,
            unlockUnverifiedParams: false,
            activePreset: 'Studio Reference',

            // HANAC-X DSP Parameters
            dsp: {
                bypass: false,
                autoBypassTriggered: false,
                bass: 0,
                bassFreq: 85,
                mid: 0,
                treble: 0,
                mudCut: 0,
                clarity: 0,
                deEsserOn: true,
                deEsserThresh: -18,
                deEsserDepth: 1.5,
                sibilanceGuard: true,
                transientKeep: 50,
                bassEnhance: 0,
                monitorGain: 0,
                loudnessMatch: true,
                limiterOn: true,
                limiterCeiling: -0.3,
                width: 100,
                stage: 50,
                depth: 30,
                height: 0,
                earlyRef: 20,
                lateRef: 15,
                roomMix: 0,
                roomSize: 100,
                roomDamping: 35,
                eq10: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
                // Advanced Master Stage
                exciterAmount: 0, glueAmount: 0, advRelease: 80, advLookahead: true, truePeak: true,
                airAmount: 0, exFreq: 110, exWarmth: 0, glueAttack: 12, glueRelease: 220, glueMix: 100, glueSc: 20, glueMakeup: 0, limAdaptive: false, limClip: 0,
                vocalDrive: 0, vocalWarmth: 30, vocalMix: 100, vocalLow: 180, vocalHigh: 6000, dblAmount: 0, dblTime: 22, dblDepth: 50, dblSpread: 80,
                mbAmount: 0, mbLow: 0, mbMid: 0, mbHigh: 0, autoEqStrength: 50, autoEqTilt: -1, bassMonoHz: 0,
                // New integration preferences. These are settings, not proof that a native/WASM backend is loaded.
                browserCaptureGainDb: 0,
                browserCaptureAutoStop: true,
                nativePlaybackCaptureRequested: false,
                nativeOboeBackendRequested: false,
                pluginRuntimeRequested: false,
                pluginNeuralPermissionRequested: false,
                neuralShadowTelemetryEnabled: true,
                usdTelemetryEnabled: true,
                stereoTelemetryEnabled: true,
                extendedDiagnosticsEnabled: true
            },

            // Neural Observer & Telemetry State
            neural: {
                assistEnabled: false,
                outOfSyncSim: false,
                metrics: {
                    tonalAttention: 0,
                    temporalNovelty: 0,
                    temporalPersistence: 0,
                    competitionSelectivity: 0,
                    stereoAsymmetry: 0,
                    noiseAttention: 0,
                    bandSensitivity: 0,
                    evidenceStrength: 0
                },
                activeHint: null
            },

            // System & Monitoring Telemetry
            system: {
                sampleRateTarget: 48000,
                bufferQueueSize: 256,
                autoBypassProtection: true,
                audioDisconnected: false,
                droppedBlocks: 0,
                dspProcTimeMs: 0.42
            },

            // Runtime-only capture status; browser permission and active tracks are never restored from localStorage.
            captureRuntime: { active: false, mode: 'none', status: 'idle', error: '', sampleRate: 0, channels: 0, startedAt: 0 },
            audioIntelligence: {
                rmsDbfs: -60, peakDbfs: -60, crestDb: 0, zeroCrossingRate: 0,
                centroidHz: 0, bandwidthHz: 0, rolloffHz: 0, flatness: 0,
                stereoDelaySamples: 0, stereoDelayMs: 0, stereoCorrelation: 0, stereoBalanceDb: 0
            },

            // Settings Sub-page: null | 'audio' | 'visuals' | 'matrix' | 'about'
            settingsSubPage: null,

            // Audio Engine Playback State
            isPlaying: false,
            sourceType: 'synth',       // 'synth' | 'pink' | 'sweep' | 'file'
            stems: { kick: true, pad: true, hat: true, vocal: true },
            activeTrackIndex: 0,
            virtualTime: 0,
            virtualDuration: 222,
            songs: [],
            folders: [] // ไม่แสดงโฟลเดอร์ตัวอย่างที่ไม่ได้สแกนจากอุปกรณ์จริง
        };

        // ไม่มีเพลงตัวอย่าง: Library แสดงเฉพาะไฟล์ที่ผู้ใช้นำเข้าหรือสแกนพบจริง
        const BUILTIN_TRACKS = [];
