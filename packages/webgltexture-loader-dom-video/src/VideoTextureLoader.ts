import {
  createTexture,
  globalRegistry,
  WebGLTextureLoaderAsyncHashCache,
} from "webgltexture-loader";

/**
 * Loads an `HTMLVideoElement` into a WebGL texture.
 *
 * A video is not necessarily decoded yet when `load()` is called, so the
 * loader polls `videoWidth` until the element reports a usable frame. The
 * polling loop is tied to the loader lifecycle:
 *
 * - `cancelLoad()` / `dispose()` / `handleContextLost()` call the `dispose`
 *   returned by `loadNoCache`, which stops the timer and makes any pending
 *   callback a no-op (it never creates a texture afterwards);
 * - `WebGLTextureLoaderAsyncHashCache` tracks a per-input generation so a
 *   result that still arrives late is released rather than cached;
 * - after a context restoration the parent recreates the texture for every
 *   video it had already loaded (and refreshes its size).
 */
export default class VideoTextureLoader extends WebGLTextureLoaderAsyncHashCache<HTMLVideoElement> {
  override canLoad(input: unknown): boolean {
    return input instanceof HTMLVideoElement;
  }

  override inputHash(input: HTMLVideoElement) {
    return input;
  }

  override loadNoCache(input: HTMLVideoElement) {
    const { gl } = this;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;

    const dispose = () => {
      disposed = true;
      if (timeout !== undefined) {
        clearTimeout(timeout);
        timeout = undefined;
      }
    };

    const promise = new Promise<{
      texture: WebGLTexture;
      width: number;
      height: number;
    }>((resolve) => {
      const checkVideoReady = () => {
        timeout = undefined;
        // Cancelled / disposed / context lost meanwhile: stop polling and
        // never allocate a texture for a request nobody is waiting on.
        if (disposed) return;
        if (input.videoWidth > 0) {
          const { videoWidth: width, videoHeight: height } = input;
          const texture = createTexture(gl);
          gl.bindTexture(gl.TEXTURE_2D, texture);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, input);
          resolve({ texture, width, height });
        } else {
          timeout = setTimeout(checkVideoReady, 100);
        }
      };
      checkVideoReady();
    });
    return { dispose, promise };
  }

  override update(input: HTMLVideoElement): void {
    const { gl } = this;
    const res = this.get(input);
    if (!res) return;
    gl.bindTexture(gl.TEXTURE_2D, res.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, input);
  }
}

globalRegistry.add(VideoTextureLoader);
