import type { KernelMessage, KernelReport } from "$library/expression";

// Управление горячей заменой ядра в AudioWorkletNode.
//
// Каждая успешно скомпилированная формула получает монотонно возрастающий номер версии.
// Контроллер помнит:
//   #version — номер последней опубликованной формулы (текущее желаемое состояние);
//   #active  — версию ядра, которое реально установлено в процессор (по его отчётам);
//   #epoch   — поколение подключения; растёт при каждом connect/disconnect, чтобы
//              асинхронный запуск старого поколения не мог оживить отсоединённый узел.
//
// Отчёты процессора принимаются только если их версия совпадает с #version:
// устаревший ok/error не влияет ни на активное ядро, ни на ошибку в интерфейсе.

// Минимальный контракт порта. DOM MessagePort отдаёт в onmessage MessageEvent
// (надмножество { data }), поэтому в продакшен-коде он оборачивается адаптером,
// а тесты работают с заглушкой этого типа напрямую.
export type WorkletPort = {
  postMessage(message: unknown): void;
  onmessage: ((event: { data: unknown; }) => void) | null;
};

export type KernelNode = {
  port: WorkletPort;
};

export type StartedNode = {
  node: KernelNode;
  // Отключает обвязку (audio-connections), созданную вместе с процессором
  dispose?: () => void;
  // Полностью снимает обработчик с реального порта (адаптер DOM MessagePort)
  detach?: () => void;
};

export type KernelControllerOptions = {
  // Асинхронно создаёт и подключает новый процессор (загрузка worklet + AudioWorkletNode)
  start(): Promise<StartedNode>;
  // Вызывается, когда процессор подтвердил установку ядра версии version
  onActive?(version: number): void;
  // Ошибка загрузки ядра текущей версии; строка '' — ошибок нет
  onError?(error: string): void;
  // Процессор не удалось создать вообще (сбой загрузки модуля worklet)
  onStartError?(error: string): void;
};

export class KernelController {
  #options: KernelControllerOptions;
  #epoch = 0;
  #version = 0;
  #active = 0;
  #node: KernelNode | null = null;
  #dispose: (() => void) | null = null;
  #detach: (() => void) | null = null;
  #lastKernel: string | null = null;
  #stopped = false;
  #error = '';

  constructor(options: KernelControllerOptions) {
    this.#options = options;
  }

  get version() {
    return this.#version;
  }

  get activeVersion() {
    return this.#active;
  }

  get error() {
    return this.#error;
  }

  get isConnected() {
    return !this.#stopped;
  }

  get currentNode() {
    return this.#node;
  }

  // Подключает процессор. Все запуски до завершения текущего поколения отменяются на старте.
  connect() {
    const epoch = ++this.#epoch;
    this.#stopped = false;
    this.#start(epoch);
  }

  // Отсоединяет узел: после этого сюда нельзя ничего отправить, а опоздавший запуск
  // или отчёт процессора обязаны быть проигнорированы.
  disconnect(stopMessage?: unknown) {
    this.#epoch++;
    this.#stopped = true;

    const node = this.#node;
    const dispose = this.#dispose;
    const detach = this.#detach;
    this.#node = null;
    this.#dispose = null;
    this.#detach = null;

    if (node) {
      node.port.onmessage = null;
      if (stopMessage !== undefined)
        node.port.postMessage(stopMessage);
    }

    detach?.();
    dispose?.();
  }

  // Публикует новое ядро. Возвращает его монотонный номер версии.
  publish(kernel: string): number {
    if (this.#stopped)
      return this.#version;

    const version = ++this.#version;
    this.#send({ kernel, version });
    return version;
  }

  async #start(epoch: number) {
    let started: StartedNode;

    try {
      started = await this.#options.start();
    } catch (error) {
      if (this.#stale(epoch))
        return;

      console.error(error);
      this.#error = 'Failed to load the expression processor';
      this.#options.onStartError?.(this.#error);
      return;
    }

    // Пока шла асинхронная загрузка, узел отсоединили или переподключили — результат в утиль
    if (this.#stale(epoch)) {
      started.detach?.();
      started.dispose?.();
      return;
    }

    const { node, dispose, detach } = started;
    node.port.onmessage = event => this.#onReport(event.data);
    this.#node = node;
    this.#dispose = dispose ?? null;
    this.#detach = detach ?? null;

    // Процессор свежий: ни одно ядро в нём ещё не установлено
    this.#active = 0;

    // Доустанавливаем последнее желаемое ядро, если формула уже опубликована
    if (this.#version > 0 && this.#lastKernel !== null)
      this.#send({ version: this.#version, kernel: this.#lastKernel });
  }

  #stale(epoch: number) {
    return epoch !== this.#epoch || this.#stopped;
  }

  #send(message: KernelMessage) {
    this.#lastKernel = message.kernel;

    // На остановленный или ещё не созданный процессор ничего не уходит
    if (!this.#node || this.#stopped)
      return;

    this.#node.port.postMessage(message);
  }

  #onReport(data: unknown) {
    const report = data as Partial<KernelReport> | null;

    if (!report || typeof report.version !== 'number')
      return;

    // Ответ относится к формуле, которую уже сменили или отменили — интерфейс не трогаем
    if (report.version !== this.#version || this.#stopped)
      return;

    if (report.ok) {
      this.#active = report.version;
      this.#error = '';
      this.#options.onActive?.(report.version);
      return;
    }

    // Процессор не смог собрать ядро и продолжает играть предыдущее
    this.#error = 'Failed to load the compiled expression';
    this.#options.onError?.(this.#error);
  }
}
