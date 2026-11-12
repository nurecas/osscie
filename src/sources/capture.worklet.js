// AudioWorklet that hands blocks of input samples to the main thread, one Float32Array per channel.

class OsscieCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.channels = Math.max(1, Math.min(8, o.channels | 0 || 2));
    this.block = Math.max(128, Math.min(16384, o.block | 0 || 1024));
    this.alloc();
  }

  alloc() {
    this.buf = Array.from({ length: this.channels }, () => new Float32Array(this.block));
    this.n = 0;
  }

  process(inputs) {
    const input = inputs[0];
    const frames = input && input[0] ? input[0].length : 128;
    let i = 0;
    while (i < frames) {
      const take = Math.min(frames - i, this.block - this.n);
      for (let c = 0; c < this.channels; c++) {
        const src = input && (input[c] || input[0]);
        if (src) this.buf[c].set(src.subarray(i, i + take), this.n);
        else this.buf[c].fill(0, this.n, this.n + take);
      }
      this.n += take;
      i += take;
      if (this.n === this.block) {
        this.port.postMessage({ data: this.buf }, this.buf.map((b) => b.buffer));
        this.alloc();
      }
    }
    return true;
  }
}

registerProcessor('osscie-capture', OsscieCapture);
