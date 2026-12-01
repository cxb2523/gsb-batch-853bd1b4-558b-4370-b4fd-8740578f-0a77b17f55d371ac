// happy-dom lacks the MediaError constructor used by the video error handler.
class MediaErrorStub {
  readonly code: number
  readonly message: string

  static MEDIA_ERR_ABORTED = 1
  static MEDIA_ERR_NETWORK = 2
  static MEDIA_ERR_DECODE = 3
  static MEDIA_ERR_SRC_NOT_SUPPORTED = 4

  constructor(code: number, message = '') {
    this.code = code
    this.message = message
  }
}

// @ts-expect-error — DOM lib expects the browser constructor; the double is API-compatible.
globalThis.MediaError ??= MediaErrorStub
