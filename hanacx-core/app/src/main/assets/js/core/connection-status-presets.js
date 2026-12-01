 /* ----------------------------------------------------------------------
 1. PR #116 CONNECTION STATUS REGISTRY & SOUND LAB PRESETS
 ---------------------------------------------------------------------- */
        const PR116_STATUS_META = {
            connected:  { label: 'เชื่อมต่อแล้ว', badgeClass: 'aura-accent-soft', desc: 'มีเส้นทางควบคุมและประมวลผลเสียงใน DSP จริง' },
            wired:      { label: 'มีโครงสร้าง', badgeClass: 'aura-subsurface', desc: 'มีโมดูลประมวลผลใน Graph แล้ว ควรตรวจการตอบสนองตามสัญญาณ' },
            unverified: { label: 'ต้องยืนยัน', badgeClass: 'aura-subsurface opacity-85', desc: 'ยังไม่มีผลทดสอบ Runtime บนฮาร์ดแวร์จริง (ล็อกความปลอดภัยไว้)' },
            concept:    { label: 'แนวคิด', badgeClass: 'aura-subsurface opacity-65', desc: 'แนวคิดเพิ่มเติมสำหรับเวอร์ชันถัดไป ซ่อนเป็นค่าเริ่มต้น' }
        };

        const PR116_MATRIX_ITEMS = [
            { group: 'Tone & EQ', name: 'Bass Gain & Bass Frequency (40–250 Hz)', status: 'connected', hook: 'BiquadFilterNode (lowshelf)' },
            { group: 'Tone & EQ', name: 'Mid (1 kHz) & Treble (10 kHz)', status: 'connected', hook: 'BiquadFilterNode (peaking + highshelf)' },
            { group: 'Tone & EQ', name: 'Mud Cut (280 Hz, 0–6 dB)', status: 'connected', hook: 'BiquadFilterNode (peaking cut)' },
            { group: 'Tone & EQ', name: '5 / 10-Band Biquad EQ (31 Hz – 16 kHz)', status: 'wired', hook: '10x Series BiquadFilterNodes' },
            { group: 'Vocal & Clarity', name: 'Vocal Clarity (2.8 kHz Presence)', status: 'connected', hook: 'BiquadFilterNode (peaking +Q)' },
            { group: 'Vocal & Clarity', name: 'Vocal Drive (harmonic saturation, loudness-matched)', status: 'connected', hook: 'AuraMaster worklet / native VocalSaturator' },
            { group: 'Vocal & Clarity', name: 'Vocal Doubler (stereo ADT)', status: 'connected', hook: 'AuraMaster worklet / native VocalDoubler' },
            { group: 'Vocal & Clarity', name: 'De-esser & De-esser Depth (0–8 dB)', status: 'connected', hook: '6.5 kHz Dynamic Envelope Attenuation' },
            { group: 'Vocal & Clarity', name: 'Sibilance Guard & Transient Preservation', status: 'wired', hook: 'HF Envelope Detector + Attack Makeup' },
            { group: 'Bass & Dynamics', name: 'Bass Enhancement & Monitor Gain', status: 'connected', hook: 'Harmonic Sub-Shelf + Output GainNode' },
            { group: 'Bass & Dynamics', name: 'Loudness Match (Auto-Gain Compensation)', status: 'connected', hook: 'Inverse EQ Energy Gain Compensation' },
            { group: 'Bass & Dynamics', name: 'Shared Peak Limiter & Auto-Bypass on Failure', status: 'connected', hook: 'Brickwall DynamicsCompressor + Relay Bypass' },
            { group: 'Spatial & Room', name: 'Stereo Width (0–200% Mid/Side)', status: 'connected', hook: 'ChannelSplitter M/S Gain Matrix' },
            { group: 'Spatial & Room', name: 'Room Mix, Early/Late Reflections, Size & Damping', status: 'wired', hook: 'Procedural true-stereo hall IR (ConvolverNode, early + late)' },
            { group: 'Spatial & Room', name: 'Stage & Depth Positioning', status: 'unverified', hook: 'Cross-Delay Haas & Pre-Delay Offset' },
            { group: 'Spatial & Room', name: 'Spatial Height Elevation', status: 'concept', hook: 'HRTF Pinna Notch Concept (Pending)' },
            { group: 'Neural Observer', name: '8-Metric Parallel Acoustic Telemetry', status: 'connected', hook: 'Non-Destructive FFT/RMS Sidechain' },
            { group: 'Neural Observer', name: 'Neural Assist Hints (Permission Gated)', status: 'wired', hook: 'Advisory Suggestion Engine (Non-PCM)' },
            { group: 'Radio Module', name: 'Global Radio Browser API & Direct Stream DSP', status: 'connected', hook: 'Full Radio Tab + Radio Browser API + Float32 PEQ' }
        ];

        const SOUND_LAB_PRESETS = {
            'Studio Reference': {
                desc: 'ตอบสนองความถี่ราบเรียบ ตรงตามต้นฉบับ 100%',
                bass: 0, bassFreq: 85, mid: 0, treble: 0, mudCut: 0,
                clarity: 0, deEsserOn: true, deEsserThresh: -18, deEsserDepth: 1.5, sibilanceGuard: true, transientKeep: 50,
                bassEnhance: 0, monitorGain: 0, loudnessMatch: true, limiterOn: true, limiterCeiling: -0.3,
                width: 100, stage: 50, depth: 30, height: 0, earlyRef: 20, lateRef: 15, roomMix: 0, roomSize: 100, roomDamping: 35,
                eq10: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
            },
            'Natural Vocal': {
                desc: 'ดันเสียงร้องคมชัด ลดเสียงขุ่น 280Hz และคุมเสียง ซ/ส',
                bass: 1.5, bassFreq: 80, mid: 1.0, treble: 1.5, mudCut: 2.5,
                clarity: 4.2, deEsserOn: true, deEsserThresh: -22, deEsserDepth: 4.5, sibilanceGuard: true, transientKeep: 75,
                bassEnhance: 10, monitorGain: 0, loudnessMatch: true, limiterOn: true, limiterCeiling: -0.5,
                width: 112, stage: 55, depth: 35, height: 10, earlyRef: 25, lateRef: 20, roomMix: 14, roomSize: 95, roomDamping: 45,
                eq10: [1.0, 1.5, 0.5, -2.5, -0.5, 1.2, 3.8, 2.5, -1.5, 1.5]
            },
            'Warm Analog': {
                desc: 'เบสอุ่นลึก กลางนุ่ม ลดความจัดจ้านย่านแหลม',
                bass: 4.5, bassFreq: 95, mid: 0.5, treble: -1.5, mudCut: 1.5,
                clarity: 1.5, deEsserOn: true, deEsserThresh: -20, deEsserDepth: 3.0, sibilanceGuard: true, transientKeep: 60,
                bassEnhance: 35, monitorGain: 0, loudnessMatch: true, limiterOn: true, limiterCeiling: -0.5,
                width: 108, stage: 52, depth: 40, height: 5, earlyRef: 30, lateRef: 25, roomMix: 18, roomSize: 105, roomDamping: 55,
                eq10: [4.2, 3.5, 1.8, -1.5, 0.5, 0.8, 1.2, -0.8, -1.5, -1.0]
            },
            'Spatial Stage': {
                desc: 'ขยายเวทีเสียงกว้างและมิติห้องสะท้อน Early/Late',
                bass: 2.5, bassFreq: 75, mid: -0.5, treble: 2.5, mudCut: 2.0,
                clarity: 3.0, deEsserOn: true, deEsserThresh: -19, deEsserDepth: 2.5, sibilanceGuard: true, transientKeep: 70,
                bassEnhance: 20, monitorGain: 0, loudnessMatch: true, limiterOn: true, limiterCeiling: -0.3,
                width: 148, stage: 75, depth: 65, height: 35, earlyRef: 48, lateRef: 42, roomMix: 32, roomSize: 128, roomDamping: 28,
                eq10: [2.5, 1.8, 0.0, -2.0, -0.5, 0.5, 2.5, 2.0, 2.2, 2.8]
            },
            'Bass Precision': {
                desc: 'ซับเบสแน่นกระชับ ตัดเสียงขุ่นมัว ไม่บวมทับเสียงร้อง',
                bass: 6.5, bassFreq: 65, mid: 0.0, treble: 1.8, mudCut: 3.5,
                clarity: 2.5, deEsserOn: true, deEsserThresh: -18, deEsserDepth: 2.5, sibilanceGuard: true, transientKeep: 80,
                bassEnhance: 55, monitorGain: 0, loudnessMatch: true, limiterOn: true, limiterCeiling: -0.5,
                width: 115, stage: 50, depth: 30, height: 0, earlyRef: 20, lateRef: 12, roomMix: 8, roomSize: 90, roomDamping: 40,
                eq10: [6.5, 5.0, 1.5, -3.5, -1.0, 0.5, 2.2, 1.5, 1.2, 2.0]
            },
            'Late Night': {
                desc: 'ฟังสบายตอนกลางคืน คุมไดนามิกและยอดพีคอัตโนมัติ',
                bass: 3.5, bassFreq: 90, mid: 1.5, treble: 1.0, mudCut: 2.0,
                clarity: 3.2, deEsserOn: true, deEsserThresh: -22, deEsserDepth: 4.0, sibilanceGuard: true, transientKeep: 40,
                bassEnhance: 25, monitorGain: -2.0, loudnessMatch: true, limiterOn: true, limiterCeiling: -2.0,
                width: 105, stage: 45, depth: 25, height: 0, earlyRef: 22, lateRef: 18, roomMix: 12, roomSize: 95, roomDamping: 50,
                eq10: [3.5, 2.5, 0.5, -2.0, 1.0, 1.8, 3.0, 1.5, 0.5, 1.0]
            }
        };

        const EQ10_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
