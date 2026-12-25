// Small decodable JPEGs of one synthetic colour gradient (never a real photo), so tests can compare decoded pixels.
// Made once with Pillow (libjpeg-turbo) and FFmpeg (lossless), then committed: the test tools have no JPEG encoder.
import { concat } from '../../src/core/bytes';

const from64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Baseline 4:2:0 with DRI and restart markers. */
export const JPEG_RESTART = from64('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAYACgDASIAAhEBAxEB/8QAGQAAAwEBAQAAAAAAAAAAAAAAAAQFBgIH/8QAIhAAAQMDBQEBAQAAAAAAAAAAAQACAwQFERIhIjFRYZHR/8QAGAEAAwEBAAAAAAAAAAAAAAAABAUGAQf/xAAqEQABAwIDBQkAAAAAAAAAAAABAAMEAiEREkEFMVGhwRMUFSJScdHh8P/dAAQAAv/aAAwDAQACEQMRAD8A84gtPXFUIrY1jdTsAfVXjp3nZjA0ekZKZhtZccuBJ9Kbd9Zb8sejMeO4fJ5e6AjTid5UhlOBtHHk+lMR2+SXGvJ+LQQ2sNGXAAelNMpmMOGM1n8CGkSKyMZTmA4fQueapok70r//0JEFp64oWjZRSyd7DwbIWeIt02baJHEnDoVcNzTluVxHbmRgF+AmGU+RiOPH0oQhNozHWH+wasMBfW/7RcKhuVEYlf/RtR258hBfkqhBauuKEJfGZprqzV3J1KTx36xqm46SJnQ1Hwf1CEKfd2rKzkUEUgHCwHXFUrVZyr//2Q==');
/** Progressive, ten scans, tables between scans, restart markers. */
export const JPEG_PROGRESSIVE = from64('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wgARCAAYACgDASIAAhEBAxEB/8QAGQAAAwEBAQAAAAAAAAAAAAAAAAMEBQIG/8QAGAEAAwEBAAAAAAAAAAAAAAAAAwQFAQb/3QAEAAL/2gAMAwEAAhADEAAAAfN0WMbXkZoNFT//0IzSMucsAXCf/9G2gF02gT6X/8QAGRAAAwEBAQAAAAAAAAAAAAAAAAEDEgIR/9oACAEBAAEFAlIUz//QyKbZ/9FSFyf/0lIUj//TyYbP/9RT8Mn/1VP0Uj//1lyj/8QAGREAAwEBAQAAAAAAAAAAAAAAAAIDASFR/9oACAEDAQE/AZ3JX8P/0Ftwi2n/0Zvou8P/xAAfEQABAwMFAAAAAAAAAAAAAAACAAEDBBEhEhMUMkP/2gAIAQIBAT8B3gHEbXUkj+pL/9DkC3UVUTEB6BX/0YwZ3u6KqlvjC//EABcQAQEBAQAAAAAAAAAAAAAAABAAASH/2gAIAQEABj8CP//Q5h//0T//0j//0z//1LmX/9U//9a//8QAGRAAAwEBAQAAAAAAAAAAAAAAAAExEWFB/9oACAEBAAE/IeYlLWf/0ECgf//R5jPFh//S2plT/9NIotED/9RFCB//1WUcj//WS6f/2gAMAwEAAgADAAAAENQ//9DL3//RA9//xAAZEQEBAAMBAAAAAAAAAAAAAAABABARMUH/2gAIAQMBAT8QZ64n/9BemQbb/9Efs8//xAAgEQEAAQQCAgMAAAAAAAAAAAABEQAhMUFRoXHB0eHw/9oACAECAQE/ENwucHy9eaSTAcfRd7r/0MRU5WPTWL5Bfd/2q//RzJXbU6MAxYPc1//EABwQAQACAwEBAQAAAAAAAAAAAAEAESExUWGR0f/aAAgBAQABPxDVGNAez//QIxY9ZQ5vk//R1QnBjqWz/9JFYV6wBYA6z//Tfq/8JvsHDE//1BhqS4qj1n//1VhuzXH/1tOW4fs//9k=');
/** Four components with an Adobe header. */
export const JPEG_CMYK = from64('/9j/7gAOQWRvYmUAZAAAAAAA/9sAQwAKBwcIBwYKCAgICwoKCw4YEA4NDQ4dFRYRGCMfJSQiHyIhJis3LyYpNCkhIjBBMTQ5Oz4+PiUuRElDPEg3PT47/8AAFAgAGAAoBEMRAE0RAFkRAEsRAP/EABkAAQEBAQEBAAAAAAAAAAAAAAAGBQcECP/EACoQAAECBAYBAwUBAAAAAAAAAAECEQADBAUGEhUhQWIxEyIyBxQjgaFC/9oADgRDAE0AWQBLAAA/AOU2/iOa6L1jNtGCPj+L+R2aKe38Q0XrFYmw22xUP3t1qJNJTp/3NLZixOVI8qUwLAOS2whFNb+IaL1jJq/qHRSUGThy1LqZoUU/cVicspgQxCQcygQ/kpI22O4hFPb+IaL1jCnyMQ4n9IXmvnVSJbZZTBEsEOysiQE5vcQ7OxZ4RTW/iGi9YoLRgj4/i/kI+ZbfxHQNF6x4qrH95rJi5Nht8m3052ROmo9Wdsp82/sDhgUspt9/DIp7fxDResZlHhWquFUaqtmTqqomNnmzlla1MGDk7nYAfqEU1v4hovWK2jwrS2+lNVWzJNLTy2zzZywhCXLBydhuQP3CKe38Q0XrHlrsb2GzzxTWmjXeZqFNMWhfpyQxILLIOYuB4GUguFQimt/ENF6xP1dyxTiVZFVWLpqZSSg0tG8qUUkAKBALqBbwonyWYFoR8y2/iOgaL1iwm2yzYapUVN4rJNIhXwC91r3AOVIdSmzB2BZ3MIp7fxDResYdd9Q1TZAkYZtS5Klp3qq1IKkEgj2oSSHHtIJJHkFMIprfxDResZE22XnEtUipvFZOq1p+AXshGwBypDJS+UOwDs5hFPb+IaL1intGCPj+L+Qimt/ENF6wqsUYUsctaKadqtWjZMmkGZBJS4JmfHL4BKSoh/BYwj//2Q==');
/** RGB components: only the Adobe header (transform 0) says they are not YCbCr. */
export const JPEG_ADOBE_RGB = from64('/9j/7gAOQWRvYmUAZAAAAAAA/9sAQwAKBwcIBwYKCAgICwoKCw4YEA4NDQ4dFRYRGCMfJSQiHyIhJis3LyYpNCkhIjBBMTQ5Oz4+PiUuRElDPEg3PT47/8AAEQgAGAAoAwERAAIRAAMRAP/EABkAAQEBAQEBAAAAAAAAAAAAAAYABQcECP/EACoQAAECBAYBAwUBAAAAAAAAAAECEQADBAUGEhUhQWIxEyIyBxQjgaFC/9oADAMBAAIAAwAAPwDlNv4jmui9YzbRgj4/i/kJ7fxFovWFibDbbFQ/e3Wok0lOn/c0tmLE5UjypTAsA5LbCE1v4i0XrGTV/UOikoMnDlqXUzQop+4rE5ZTAhiEg5lAh/JSRtsdxCe38RaL1jCnyMQ4n9IXmvnVSJbZZTBEsEOysiQE5vcQ7OxZ4TW/iLResILRgj4/i/kfMtv4joGi9Y8VVj+81kxcmw2+Tb6c7InTUerO2U+bf2BwwKWU2+/hk9v4i0XrGZR4VqrhVGqrZk6qqJjZ5s5ZWtTBg5O52AH6hNb+ItF6wto8K0tvpTVVsyTS08ts82csIQlywcnYbkD9wnt/EWi9Y8tdjew2eeKa00a7zNQppi0L9OSGJBZZBzFwPAykFwqE1v4i0XrB+ruWKcSrIqqxdNTKSUGlo3lSikgBQIBdQLeFE+SzAtHzLb+I6BovWGE22WbDVKipvFZJpEK+AXute4BypDqU2YOwLO5hPb+ItF6xh131DVNkCRhm1LkqWneqrUgqQSCPahJIce0gkkeQUwmt/EWi9YyJtsvOJapFTeKydVrT8AvZCNgDlSGSl8odgHZzCe38RaL1hPaMEfH8X8hNb+ItF6xVWKMKWOWtFNO1WrRsmTSDMgkpcEzPjl8AlJUQ/gsY/9k=');
/** Lossless (SOF3), which has no quantisation table. */
export const JPEG_LOSSLESS = from64('/9j/xAGiAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgsBAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKCxAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6EQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIygQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/wwARCQAIAAgDAREAAhEAAxEA/9oADAMBAAIQAxABAAD5b+y/qAAAAAAAAAAAAAAAAAAAAAAAAAADc/g/+jsP+8P5xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/9k=');

/** The restart-marker picture as an encoder that pads every restart marker and the end marker with fill bytes writes it. */
export function withFillBytes(jpeg: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < jpeg.length; i++) {
    const marker = jpeg[i + 1]!;
    if (jpeg[i] === 0xff && marker >= 0xd0 && marker <= 0xd9 && marker !== 0xd8) out.push(0xff, 0xff);
    out.push(jpeg[i]!);
  }
  return Uint8Array.from(out);
}

/** Inserts whole segments directly after the start-of-image marker. */
export const afterSoi = (jpeg: Uint8Array, ...segments: Uint8Array[]): Uint8Array => concat(jpeg.subarray(0, 2), ...segments, jpeg.subarray(2));

export const segment = (marker: number, payload: Uint8Array): Uint8Array =>
  concat(Uint8Array.of(0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff), payload);
