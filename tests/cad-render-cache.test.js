import test from 'node:test';
import assert from 'node:assert/strict';
import { Renderer, clearImageCache, imageCacheKeys, imageCacheSize } from '../src/cad/renderer.js';
import { Viewport } from '../src/cad/viewport.js';
import { createDocument, addEntities } from '../src/cad/document.js';

// Ambiente falso: Image registra cada criação e conclui a carga de forma síncrona;
// Path2D registra os comandos para contar os trechos gerados; o ctx registra clip/stroke/fill.
// Nada toca a rede nem o navegador.
let createdImages = [];

class FakeImage {
    constructor() {
        createdImages.push(this);
        this.complete = false;
        this.naturalWidth = 0;
        this.naturalHeight = 0;
        this.width = 0;
        this.height = 0;
        this._src = '';
        this.onload = null;
        this.onerror = null;
    }
    set src(value) {
        this._src = value;
        this.complete = true;
        this.naturalWidth = 64;
        this.naturalHeight = 32;
        this.width = 64;
        this.height = 32;
        this.onload?.();
    }
    get src() { return this._src; }
}

class FakePath2D {
    constructor() {
        FakePath2D.instances.push(this);
        this.ops = [];
    }
    moveTo(x, y) { this.ops.push(['M', x, y]); }
    lineTo(x, y) { this.ops.push(['L', x, y]); }
    arc() { this.ops.push(['A']); }
    closePath() { this.ops.push(['C']); }
    rect(x, y) { this.ops.push(['R', x, y]); }
}
FakePath2D.instances = [];

const oldImage = globalThis.Image;
const oldPath2D = globalThis.Path2D;
globalThis.Image = FakeImage;
globalThis.Path2D = FakePath2D;

test.after(() => {
    globalThis.Image = oldImage;
    if (oldPath2D === undefined) delete globalThis.Path2D;
    else globalThis.Path2D = oldPath2D;
});

test.beforeEach(() => {
    createdImages = [];
    FakePath2D.instances = [];
    clearImageCache();
});

function recordingCanvas(log) {
    const ctx = new Proxy({}, {
        get(target, prop) {
            if (prop in target) return target[prop];
            if (prop === 'clip') return (path) => log.push({ op: 'clip', path });
            if (prop === 'stroke') return (path) => log.push({ op: 'stroke', path });
            if (prop === 'fill') return (path) => log.push({ op: 'fill', path });
            if (prop === 'drawImage') return (img, ...args) => log.push({ op: 'drawImage', img, args });
            return () => {};
        },
        set(target, prop, value) { target[prop] = value; return true; },
    });
    return { width: 800, height: 600, style: {}, getContext: () => ctx };
}

const opsOf = (log, op) => log.filter((entry) => entry.op === op);
const lineCount = (path) => path?.ops?.filter((o) => o[0] === 'L').length ?? 0;

function imageEntity(extra = {}) {
    return { id: 'scan', type: 'image', position: { x: -100, y: -100 }, width: 200, height: 200, rotation: 0, src: 'data:image/png;base64,AAAA', opacity: 1, layer: '0', ...extra };
}

function hatchEntity(extra = {}) {
    const size = extra.size ?? 1000;
    return {
        id: 'hatch',
        type: 'hatch',
        layer: '0',
        pattern: 'ANSI31',
        angle: 0,
        scale: 1,
        opacity: 0.35,
        loops: [{ vertices: [{ x: -size / 2, y: -size / 2 }, { x: size / 2, y: -size / 2 }, { x: size / 2, y: size / 2 }, { x: -size / 2, y: size / 2 }] }],
        ...extra,
    };
}

function rendererWith(canvas, viewport) {
    return new Renderer(canvas, viewport);
}

function drawState(doc) {
    return { doc, selection: new Set(), hover: null };
}

test('trocar de tema descarta a variante antiga e busca a imagem com a cor de exibição nova', () => {
    const log = [];
    const canvas = recordingCanvas(log);
    const viewport = new Viewport(800, 600);
    const renderer = rendererWith(canvas, viewport);
    const doc = addEntities(createDocument(), [imageEntity()]);

    renderer.draw(drawState(doc));
    assert.equal(imageCacheSize(), 1, 'uma variante para o tema escuro');
    const [darkKey] = imageCacheKeys();
    assert.ok(darkKey.startsWith('dark\u0000'), `chave do tema escuro: ${JSON.stringify(darkKey)}`);
    assert.ok(darkKey.includes('#ffffff'), 'cor de exibição do branco no tema escuro');
    assert.equal(opsOf(log, 'drawImage').length, 1, 'desenha a imagem carregada');

    renderer.setTheme('light');
    assert.equal(imageCacheSize(), 0, 'tema antigo é descartado na troca');

    log.length = 0;
    renderer.draw(drawState(doc));
    assert.equal(imageCacheSize(), 1, 'uma variante para o tema claro');
    const [lightKey] = imageCacheKeys();
    assert.ok(lightKey.startsWith('light\u0000'), `chave do tema claro: ${JSON.stringify(lightKey)}`);
    assert.ok(lightKey.includes('#1a1a1a'), 'cor de exibição do branco no tema claro');
    assert.equal(opsOf(log, 'drawImage').length, 1, 'imagem desenhada de novo');
    assert.equal(createdImages.length, 1, 'mesmo endereço reaproveita a única Image');

    // Cor explícita da entidade entra na chave pela cor de exibição do tema claro.
    const yellowDoc = addEntities(createDocument(), [imageEntity({ id: 'scan2', color: '#ffff00' })]);
    renderer.draw(drawState(yellowDoc));
    const keys = imageCacheKeys();
    assert.equal(keys.length, 2, 'uma variante por cor de exibição');
    assert.ok(keys.some((key) => key.startsWith('light\u0000#b58a00\u0000')), `amarelo claro: ${keys.join(' | ')}`);
    assert.equal(createdImages.length, 1, 'duas variantes, uma só Image por endereço');
});

test('duas vistas iguais não criam outra entrada de cache de imagem', () => {
    const log = [];
    const renderer = rendererWith(recordingCanvas(log), new Viewport(800, 600));
    const doc = addEntities(createDocument(), [imageEntity()]);

    renderer.draw(drawState(doc));
    const firstKey = imageCacheKeys()[0];
    renderer.draw(drawState(doc));
    assert.equal(imageCacheSize(), 1);
    assert.deepEqual(imageCacheKeys(), [firstKey]);
    assert.equal(createdImages.length, 1);
    assert.equal(opsOf(log, 'drawImage').length, 2, 'desenha nos dois quadros');
});

test('zoom que cruza o limiar sub-pixel troca o padrão de linhas pela mancha', () => {
    const log = [];
    const viewport = new Viewport(800, 600);
    const renderer = rendererWith(recordingCanvas(log), viewport);
    const doc = addEntities(createDocument(), [hatchEntity()]);

    // ANSI31 com escala 1: 3,175 mm entre linhas; a escala 1 dá 3,175 px, acima do limiar de 1,5 px.
    viewport.scale = 1;
    renderer.draw(drawState(doc));
    assert.equal(opsOf(log, 'clip').length, 1, 'padrão legível recorta o contorno');
    const strokes = opsOf(log, 'stroke').filter((entry) => lineCount(entry.path) > 0);
    assert.equal(strokes.length, 1, 'traços do padrão vão para o canvas');
    assert.ok(lineCount(strokes[0].path) > 100, 'muitos traços com espaçamento visível');

    // Escala 0,1: 0,3175 px entre linhas, abaixo do limiar.
    log.length = 0;
    viewport.scale = 0.1;
    renderer.draw(drawState(doc));
    assert.equal(opsOf(log, 'clip').length, 0, 'mancha não recorta o padrão');
    assert.equal(lineCount(opsOf(log, 'stroke').find((entry) => entry.path?.ops)?.path), 0, 'não desenha traços');
    assert.equal(opsOf(log, 'fill').length, 1, 'preenche o contorno como mancha translúcida');
});

test('pan deixa de gerar os trechos de padrão fora da tela', () => {
    const log = [];
    const viewport = new Viewport(800, 600);
    const renderer = rendererWith(recordingCanvas(log), viewport);
    const entity = hatchEntity({ size: 100 });
    const doc = addEntities(createDocument(), [entity]);
    viewport.scale = 4;

    // Vista inteira sobre a hachura.
    renderer.draw(drawState(doc));
    const full = opsOf(log, 'stroke').filter((entry) => lineCount(entry.path) > 0);
    assert.equal(full.length, 1);
    const fullLines = lineCount(full[0].path);
    assert.ok(fullLines > 10, 'padrão inteiro desenhado');

    // Pan para a esquerda: só uma faixa de 5 mm da hachura continua visível.
    log.length = 0;
    viewport.originX = -180;
    renderer.draw(drawState(doc));
    const partial = opsOf(log, 'stroke').filter((entry) => lineCount(entry.path) > 0);
    assert.equal(partial.length, 1);
    const partialLines = lineCount(partial[0].path);
    assert.ok(partialLines > 0, 'ainda desenha a faixa visível');
    assert.ok(partialLines < fullLines * 0.75, `menos trechos na faixa visível: ${partialLines} de ${fullLines}`);
    const points = partial[0].path.ops.filter((o) => o[0] === 'M' || o[0] === 'L');
    assert.ok(points.every(([, x, y]) => x >= -1 && x <= 801 && y >= -1 && y <= 601), 'nada é gerado fora da tela');

    // Hachura inteira fora da tela: nenhum caminho de padrão é construído.
    log.length = 0;
    const before = FakePath2D.instances.length;
    viewport.originX = 100000;
    renderer.drawHatch(entity, {});
    assert.equal(FakePath2D.instances.length, before, 'early-return antes de criar Path2D');
    assert.equal(opsOf(log, 'clip').length + opsOf(log, 'fill').length, 0, 'nada desenhado fora da tela');
});

test('vista repetida reaproveita o caminho e o zoom contínuo não acumula trechos', () => {
    const log = [];
    const viewport = new Viewport(800, 600);
    const renderer = rendererWith(recordingCanvas(log), viewport);
    const doc = addEntities(createDocument(), [hatchEntity({ size: 100 })]);
    viewport.scale = 4;

    renderer.draw(drawState(doc));
    const builtFirst = FakePath2D.instances.length;
    const firstPath = opsOf(log, 'stroke').find((entry) => lineCount(entry.path) > 0)?.path;
    const firstLines = lineCount(firstPath);

    // Mesmo viewport: nenhum Path2D novo e o mesmo número de trechos.
    log.length = 0;
    renderer.draw(drawState(doc));
    assert.equal(FakePath2D.instances.length, builtFirst, 'vista idêntica não reconstrói o caminho');
    assert.equal(lineCount(opsOf(log, 'stroke').find((entry) => lineCount(entry.path) > 0)?.path), firstLines);

    // Zoom aproximado: reconstrói uma vez e só gera o que cabe na vista menor.
    log.length = 0;
    const builtBeforeZoom = FakePath2D.instances.length;
    viewport.scale = 8;
    renderer.draw(drawState(doc));
    assert.ok(FakePath2D.instances.length > builtBeforeZoom, 'zoom reconstrói o caminho');
    const zoomedPath = opsOf(log, 'stroke').find((entry) => lineCount(entry.path) > 0)?.path;
    assert.ok(zoomedPath, 'desenha o padrão no zoom novo');
    assert.ok(lineCount(zoomedPath) < firstLines, 'só o que cabe na vista é desenhado');

    // Voltar ao zoom anterior devolve exatamente o mesmo caminho, sem resíduo da vista intermediária.
    log.length = 0;
    viewport.scale = 4;
    renderer.draw(drawState(doc));
    assert.deepEqual(opsOf(log, 'stroke').find((entry) => lineCount(entry.path) > 0)?.path.ops, firstPath.ops);
});
