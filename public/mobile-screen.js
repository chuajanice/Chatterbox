// Use Android's consent-protected projection for WebViews without getDisplayMedia.
export function installMobileScreen(bridge) {
  let pending, canvas, stream, painting = false;
  function stop() {
    if (pending) pending.reject(new Error('Screen sharing ended or permission was denied.'));
    pending = null;
    const previous = stream;
    stream = null;
    canvas = null;
    for (const track of previous?.getTracks() || []) {
      track.stop();
      track.dispatchEvent(new Event('ended'));
    }
    bridge.stopShare();
  }
  window.mobileShareStopped = stop;
  window.mobileShareFrame = async jpeg => {
    if (!canvas || painting) return;
    const target = canvas;
    painting = true;
    try {
      const image = new Image();
      image.src = 'data:image/jpeg;base64,' + jpeg;
      await image.decode();
      if (target !== canvas) return;
      if (target.width !== image.width || target.height !== image.height) {
        target.width = image.width; target.height = image.height;
      }
      target.getContext('2d').drawImage(image,0,0);
      if (pending) {
        stream = target.captureStream(7);
        pending.resolve(stream);
        pending = null;
      }
    } catch { stop(); } finally { painting = false; }
  };
  return {
    start() {
      if (canvas) return Promise.reject(new Error('Screen sharing is already starting.'));
      canvas = document.createElement('canvas');
      return new Promise((resolve,reject) => {
        pending = {resolve,reject};
        bridge.startShare();
      });
    },
    stop
  };
}
