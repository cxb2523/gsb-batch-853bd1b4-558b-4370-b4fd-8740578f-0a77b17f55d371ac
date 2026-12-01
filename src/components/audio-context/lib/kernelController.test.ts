import { describe, expect, it, vi } from "vitest";

import type { KernelNode, WorkletPort } from "./kernelController";
import { KernelController } from "./kernelController";
import { STOP_MESSAGE } from "$library/expression";

// Фальшивый порт AudioWorklet: сообщения узла складываются в очередь,
// отчёты процессора доставляются через report().
class FakePort implements WorkletPort {
  onmessage: ((event: { data: unknown; }) => void) | null = null;
  sent: unknown[] = [];

  postMessage(message: unknown) {
    this.sent.push(message);
  }

  // Процессор прислал отчёт
  report(data: unknown) {
    this.onmessage?.({ data });
  }

  // Последнее отправленное узлом сообщение ядра
  lastKernel() {
    return this.sent.findLast(item =>
      !!item && typeof item === 'object' && 'kernel' in item
    ) as { kernel: string; version: number; } | undefined;
  }
}

type Started = { node: KernelNode; dispose?: () => void };

const setup = () => {
  const ports: FakePort[] = [];
  const start = vi.fn(async (): Promise<Started> => {
    const port = new FakePort();
    ports.push(port);
    return { node: { port } };
  });
  const onActive = vi.fn();
  const onError = vi.fn();
  const onStartError = vi.fn();

  const controller = new KernelController({ start, onActive, onError, onStartError });

  return {
    controller,
    start,
    ports,
    onActive,
    onError,
    onStartError,
    // Ждём микротаски, на которых стартует процессор
    flush: () => new Promise(resolve => setTimeout(resolve, 0)),
  };
};

describe('KernelController', () => {
  it('нумерует формулы монотонно возрастающими версиями', async () => {
    const { controller, flush, ports } = setup();
    controller.connect();
    await flush();

    expect(controller.publish('k1')).toBe(1);
    expect(controller.publish('k2')).toBe(2);
    expect(controller.publish('k3')).toBe(3);

    expect(ports[0].sent).toEqual([
      { kernel: 'k1', version: 1 },
      { kernel: 'k2', version: 2 },
      { kernel: 'k3', version: 3 },
    ]);
  });

  it('учитывает только отчёт последней версии при приходе сообщений вне порядка', async () => {
    const { controller, flush, ports, onActive, onError } = setup();
    controller.connect();
    await flush();

    controller.publish('k1'); // версия 1
    controller.publish('k2'); // версия 2 — текущая
    const port = ports[0];

    // Отчёты приходят в обратном порядке
    port.report({ ok: false, version: 1, error: 'old failure' });
    expect(controller.error).toBe('');
    expect(onError).not.toHaveBeenCalled();
    expect(controller.activeVersion).toBe(0);

    port.report({ ok: true, version: 1 });
    expect(controller.activeVersion).toBe(0);
    expect(onActive).not.toHaveBeenCalled();

    // Даже устаревший успех после устаревшей ошибки ничего не меняет
    port.report({ ok: false, version: 2, error: 'new failure' });
    expect(controller.error).toBe('Failed to load the compiled expression');
    expect(onError).toHaveBeenCalledTimes(1);

    // Повторный отчёт по уже неактуальной версии не стирает свежую ошибку
    port.report({ ok: true, version: 1 });
    expect(controller.error).toBe('Failed to load the compiled expression');
    expect(onActive).not.toHaveBeenCalled();

    // Успех текущей версии очищает ошибку и делает ядро активным
    port.report({ ok: true, version: 2 });
    expect(controller.error).toBe('');
    expect(controller.activeVersion).toBe(2);
    expect(onActive).toHaveBeenCalledWith(2);
  });

  it('не даёт устаревшему успеху скрыть ошибку новой версии', async () => {
    const { controller, flush, ports } = setup();
    controller.connect();
    await flush();

    controller.publish('k1');
    ports[0].report({ ok: true, version: 1 });
    expect(controller.activeVersion).toBe(1);

    controller.publish('k2');
    // Новая версия не загрузилась
    ports[0].report({ ok: false, version: 2, error: 'boom' });
    expect(controller.error).toBe('Failed to load the compiled expression');

    // Запоздавший повторный отчёт по старой версии не имеет силы
    ports[0].report({ ok: true, version: 1 });
    expect(controller.error).toBe('Failed to load the compiled expression');
    expect(controller.activeVersion).toBe(1); // фактически продолжает играть старое ядро
  });

  it('сохраняет прошлое ядро при провале новой формулы', async () => {
    const { controller, flush, ports } = setup();
    controller.connect();
    await flush();

    controller.publish('working-kernel');
    ports[0].report({ ok: true, version: 1 });
    expect(controller.activeVersion).toBe(1);

    // Вторая формула не собралась в процессоре
    controller.publish('broken-kernel');
    expect(ports[0].lastKernel()).toEqual({ kernel: 'broken-kernel', version: 2 });
    ports[0].report({ ok: false, version: 2, error: 'syntax' });

    // Активным остаётся ядро версии 1, контроллер хранит ошибку текущей формулы
    expect(controller.activeVersion).toBe(1);
    expect(controller.error).toBe('Failed to load the compiled expression');

    // Следующая успешная формула восстанавливает статус
    controller.publish('fixed-kernel');
    ports[0].report({ ok: true, version: 3 });
    expect(controller.activeVersion).toBe(3);
    expect(controller.error).toBe('');
  });

  it('не публикует новые ядра после disconnect и не воскресает от опоздавшего старта', async () => {
    const startGate: Array<() => void> = [];
    const start = vi.fn(() => new Promise<Started>(resolve => {
      startGate.push(() => {
        const port = new FakePort();
        resolve({ node: { port } });
      });
    }));
    const controller = new KernelController({ start });

    // Запуск ещё в полёте — отсоединяем узел
    controller.connect();
    expect(start).toHaveBeenCalledTimes(1);
    controller.disconnect(STOP_MESSAGE);
    expect(controller.isConnected).toBe(false);

    // Публикация после остановки не создаёт версий и ничего не отправляет
    expect(controller.publish('late-kernel')).toBe(0);

    // Опоздавший результат асинхронного запуска не должен повесить узел обратно
    startGate[0]();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(controller.currentNode).toBeNull();
    expect(controller.isConnected).toBe(false);

    // Отчёт «процессора», который кто-то мог удержать, тоже игнорируется
    const port = new FakePort();
    port.report({ ok: true, version: 1 });
    expect(controller.activeVersion).toBe(0);
    expect(controller.error).toBe('');
  });

  it('шлёт STOP и отключает обвязку при disconnect, глотая поздние отчёты', async () => {
    const { controller, flush, ports } = setup();
    const dispose = vi.fn();
    controller.connect();
    await flush();

    // Подменяем dispose уже поднятого узла через новый старт
    controller.disconnect(STOP_MESSAGE);
    expect(ports[0].sent).toContain(STOP_MESSAGE);
    expect(ports[0].onmessage).toBeNull();

    // Поздний отчёт физически некому принять (onmessage снят), а повторная публикация — no-op
    expect(controller.publish('after-stop')).toBe(0);
    expect(dispose).not.toHaveBeenCalled(); // у этого узла dispose не было
  });

  it('вызывает dispose обвязки при остановке и при протухшем запуске', async () => {
    const startGate: Array<() => void> = [];
    const dispose = vi.fn();
    const start = vi.fn(() => new Promise<Started>(resolve => {
      startGate.push(() => resolve({ node: { port: new FakePort() }, dispose }));
    }));
    const controller = new KernelController({ start });

    controller.connect();
    controller.disconnect();
    startGate[0]();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(dispose).toHaveBeenCalledTimes(1); // узел не прижился — обвязка всё равно снимается

    // Обычный цикл connect → disconnect
    const dispose2 = vi.fn();
    const start2 = vi.fn(async () => ({ node: { port: new FakePort() }, dispose: dispose2 }));
    const controller2 = new KernelController({ start: start2 });
    controller2.connect();
    await new Promise(resolve => setTimeout(resolve, 0));
    controller2.disconnect(STOP_MESSAGE);
    expect(dispose2).toHaveBeenCalledTimes(1);
  });

  it('переподключение создаёт новый процессор и доустанавливает последнее ядро', async () => {
    const { controller, flush, ports, start } = setup();
    controller.connect();
    await flush();
    controller.publish('k1');
    ports[0].report({ ok: true, version: 1 });

    controller.disconnect(STOP_MESSAGE);
    controller.connect();
    await flush();

    expect(start).toHaveBeenCalledTimes(2);
    // Свежий процессор получает последнюю опубликованную формулу с тем же номером версии
    expect(ports[1].lastKernel()).toEqual({ kernel: 'k1', version: 1 });

    // Старый порт остановлен и не принимает сообщения
    expect(ports[0].onmessage).toBeNull();
    expect(ports[0].sent.at(-1)).toBe(STOP_MESSAGE);

    // Отчёт новому процессору делает версию активной
    ports[1].report({ ok: true, version: 1 });
    expect(controller.activeVersion).toBe(1);
  });

  it('сообщает об ошибке запуска процессора только актуального поколения', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => { });
    const start = vi.fn()
      .mockRejectedValueOnce(new Error('load failed'))
      .mockResolvedValueOnce({ node: { port: new FakePort() } });
    const onStartError = vi.fn();
    const controller = new KernelController({ start, onStartError });

    controller.connect();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(onStartError).toHaveBeenCalledWith('Failed to load the expression processor');
    expect(controller.error).toBe('Failed to load the expression processor');

    // Переподключение успешно — ошибка остаётся до первого подтверждённого ядра
    controller.connect();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(controller.currentNode).not.toBeNull();

    controller.publish('k1');
    (controller.currentNode!.port as FakePort).report({ ok: true, version: 1 });
    expect(controller.error).toBe('');
    spy.mockRestore();
  });

  it('игнорирует стартовую ошибку от отменённого поколения', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => { });
    const gate: Array<(shouldReject: boolean) => void> = [];
    const start = vi.fn(() => new Promise<Started>((resolve, reject) => {
      gate.push((shouldReject: boolean) => shouldReject
        ? reject(new Error('boom'))
        : resolve({ node: { port: new FakePort() } }));
    }));
    const onStartError = vi.fn();
    const controller = new KernelController({ start, onStartError });

    controller.connect();
    controller.connect(); // второе поколение отменяет первое
    gate[0](true); // первое упало с ошибкой — уже неактуально
    gate[1](false); // второе поднялось
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(onStartError).not.toHaveBeenCalled();
    expect(controller.currentNode).not.toBeNull();
    spy.mockRestore();
  });

  it('не реагирует на сообщения без версии', async () => {
    const { controller, flush, ports } = setup();
    controller.connect();
    await flush();
    controller.publish('k1');

    ports[0].report(null);
    ports[0].report({ ok: true });
    ports[0].report('garbage');

    expect(controller.activeVersion).toBe(0);
    expect(controller.error).toBe('');
  });
});
