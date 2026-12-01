// Standalone backend must not claim that its synthetic worker processes live PCM.
const fs = require('fs');
const vm = require('vm');
const path = require('path');
let failures = 0;
const ok = (condition, message) => {
  console.log((condition ? 'PASS' : 'FAIL') + '  ' + message);
  if (!condition) failures++;
};
const window = {};
vm.runInNewContext(
  fs.readFileSync(path.join(__dirname, '../app/src/main/assets/js/audio/standalone-backend.js'), 'utf8'),
  { window }
);
const backend = window.__createStandaloneBackend();
ok(backend.applyDspState() === false, 'standalone backend refuses to claim live PCM DSP is applied');
ok(/ไม่ได้เชื่อมกับ PCM/.test(backend.lastError), 'DSP refusal explains that PCM is not connected');
ok(backend.applyStemMixer() === false, 'standalone backend refuses to claim live PCM stem mixing is applied');
ok(/ไม่ได้เชื่อมกับ PCM/.test(backend.lastError), 'stem refusal explains that PCM is not connected');
process.exit(failures ? 1 : 0);
