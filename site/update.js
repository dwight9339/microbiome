import { parseUf2, FAMILY } from './lib/uf2.js';
import { updateDevice, webUsbAvailable, isBootDevice, DEVICE_FILTERS, BOOT_FILTERS } from './lib/picoboot.js';

const $ = (id) => document.getElementById(id);
const els = {
  file: $('file'), fileInfo: $('fileInfo'), update: $('update'), allowBoot: $('allowBoot'),
  steps: $('steps'), bar: $('bar'), barLabel: $('barLabel'), msg: $('msg'), log: $('log'),
};
let image = null;
let busy = false;

function log(text) {
  const t = new Date().toLocaleTimeString();
  els.log.textContent += `[${t}] ${text}\n`;
  els.log.scrollTop = els.log.scrollHeight;
}

function message(kind, html) {
  els.msg.hidden = !kind;
  els.msg.className = `msg ${kind || ''}`;
  els.msg.innerHTML = html || '';
}

function setStep(name) {
  const order = [...els.steps.children].map((li) => li.dataset.step);
  const at = order.indexOf(name);
  if (at < 0) return;
  els.steps.querySelectorAll('li').forEach((li, i) => {
    li.classList.toggle('done', i < at || name === 'done');
    li.classList.toggle('active', i === at && name !== 'done');
  });
}

function resetSteps() {
  els.steps.querySelectorAll('li').forEach((li) => li.classList.remove('done', 'active'));
  els.bar.style.width = '0';
  els.barLabel.innerHTML = '&nbsp;';
}

const kb = (n) => `${(n / 1024).toFixed(0)} KB`;
const familyName = (f) => Object.keys(FAMILY).find((k) => FAMILY[k] === f) || `0x${f.toString(16)}`;

if (!webUsbAvailable()) {
  $('unsupported').hidden = false;
  els.file.disabled = true;
}

els.file.addEventListener('change', async () => {
  image = null;
  els.update.disabled = true;
  els.fileInfo.textContent = '';
  const f = els.file.files[0];
  if (!f) return;
  try {
    image = parseUf2(await f.arrayBuffer());
    els.fileInfo.textContent = `${f.name}: ${kb(image.bytes)} of firmware for ${familyName(image.family)}, ` +
      `0x${image.start.toString(16)}–0x${image.end.toString(16)}`;
    log(`Loaded ${f.name}: ${image.pages.size} pages, ${familyName(image.family)}`);
    els.update.disabled = !webUsbAvailable();
  } catch (e) {
    els.fileInfo.textContent = e.message;
    log(`Couldn't read ${f.name}: ${e.message}`);
  }
});

// The first time, Chrome needs a click to allow the bootloader. Try straight
// away (the Update click may still count); if Chrome says no, show a button.
async function askForBootDevice() {
  try {
    return await navigator.usb.requestDevice({ filters: BOOT_FILTERS });
  } catch (e) {
    if (e.name !== 'SecurityError') {
      log(`Bootloader chooser: ${e.name}: ${e.message}`);
      if (e.name === 'NotFoundError') return null; // user closed the chooser
    }
  }
  message('info', 'Your Microbiome is now in update mode. Chrome needs your OK once more: click <b>Allow the bootloader</b> and pick <b>RP2350 Boot</b>.');
  els.allowBoot.hidden = false;
  return new Promise((resolve) => {
    els.allowBoot.onclick = async () => {
      els.allowBoot.hidden = true;
      message();
      try {
        resolve(await navigator.usb.requestDevice({ filters: BOOT_FILTERS }));
      } catch (e) {
        log(`Bootloader chooser: ${e.name}: ${e.message}`);
        resolve(null);
      }
    };
  });
}

function guard(e) { e.preventDefault(); e.returnValue = ''; }

els.update.addEventListener('click', async () => {
  if (busy || !image) return;
  message();
  resetSteps();

  // Prefer a device Chrome already knows: a bootloader left over from an
  // interrupted update, then the running Microbiome. Otherwise ask.
  let device;
  const known = await navigator.usb.getDevices();
  device = known.find(isBootDevice) || known.find((d) => !isBootDevice(d));
  if (!device) {
    try {
      device = await navigator.usb.requestDevice({ filters: DEVICE_FILTERS });
    } catch (e) {
      log(`Chooser: ${e.name}: ${e.message}`);
      if (e.name === 'NotFoundError') {
        message('info', "No device was picked. Check the cable (some USB-C cables only charge), then click Update again.");
      } else {
        message('bad', e.message);
      }
      return;
    }
  }
  log(`Using ${device.productName || 'device'} (${device.vendorId.toString(16)}:${device.productId.toString(16)}` +
      `${device.serialNumber ? `, serial ${device.serialNumber}` : ''})`);

  busy = true;
  els.update.disabled = true;
  els.file.disabled = true;
  window.addEventListener('beforeunload', guard);
  const started = performance.now();
  try {
    await updateDevice({
      usb: navigator.usb, device, uf2: image, askForBootDevice, waitMs: 4000,
      onStep: (s) => {
        log(`step: ${s}`);
        if (s === 'restart' || s === 'wait' || s === 'permission') setStep('restart');
        else if (s === 'connect') setStep('connect');
        else if (s === 'done') { setStep('done'); els.bar.style.width = '100%'; }
      },
      onProgress: ({ phase, done, total }) => {
        setStep(phase);
        els.bar.style.width = `${(100 * done / total).toFixed(1)}%`;
        const verb = { erase: 'Erasing', write: 'Writing', verify: 'Checking' }[phase];
        els.barLabel.textContent = `${verb} ${kb(done)} of ${kb(total)}`;
      },
    });
    const secs = ((performance.now() - started) / 1000).toFixed(1);
    log(`Done in ${secs} s`);
    els.barLabel.textContent = `Finished in ${secs} s`;
    message('good', 'All done. Your Microbiome is restarting with the new firmware. You can unplug it once the world appears.');
  } catch (e) {
    log(`Failed: ${e.name}: ${e.message}`);
    message('bad', `${e.message}<br><span class="muted">Nothing is broken: the device's bootloader is built into the chip. ` +
      'Leave it plugged in and click Update again. If it still fails, hold BOOT, tap RESET, release BOOT, and try once more.</span>');
  } finally {
    busy = false;
    els.update.disabled = !image;
    els.file.disabled = false;
    els.allowBoot.hidden = true;
    window.removeEventListener('beforeunload', guard);
  }
});

navigator.usb?.addEventListener('disconnect', (e) => log(`Disconnected: ${e.device.productName || 'device'}`));
navigator.usb?.addEventListener('connect', (e) => log(`Connected: ${e.device.productName || 'device'}`));
