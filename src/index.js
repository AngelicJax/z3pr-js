import build_offsets from './offsets/index.js';
import palette_editor from './palette_editor.js';
import { maseya_blend, classic_blend } from './blends.js';

import color_f from './color_f.js';
import { le_dw_value, le_dw_bytes } from './util.js';
import random from './random/index.js';
import overworld_offsets from './offsets/overworld.json' with { type: 'json' };

import map from 'lodash/map.js';
import each from 'lodash/each.js';
import castArray from 'lodash/castArray.js';
import clamp from 'lodash/clamp.js';
import times from 'lodash/times.js';

export { default as color_f } from './color_f.js';

export function randomize_copy(rom, ...args) { return randomize(rom.slice(), ...args); }

export function randomize(rom, options = {}, next_blend) {
    if (options.mode === 'none')
        return rom;

    const algorithms = {
        maseya: ['blend_uniformly', maseya_blend, next_blend || random_blend],
        grayscale: ['blend_uniformly', (x, y) => x.grayscale(), infinite_null],
        negative: ['blend_uniformly', (x, y) => x.invert(), infinite_null],
        blackout: ['blend_uniformly', (x, y) => y, infinite_black],
        classic: ['blend_uniformly', classic_blend, next_blend || random_blend],
        dizzy: ['blend_per_color', (x, y) => color_f.hue_blend(x, y), next_blend || random_blend],
        sick: ['blend_per_color', (x, y) => color_f.luma_blend(y, x), next_blend || random_blend],
        puke: ['blend_per_color', (x, y) => y, next_blend || random_blend],
    };
    const algorithm = algorithms[options.mode];
    if (!algorithm)
        throw new Error(`Invalid randomize mode: ${options.mode}`);

    const [blend_method, blend_fn, blend_gen] = algorithm;
    const { map_rando, randomize_overworld } = options;

    // Offsets do not account for a copier header, so work on a view past it.
    const data = map_rando ? map_rando_data(rom) : rom;
    const offsets = build_offsets({
        ...options,
        randomize_overworld: randomize_overworld && !map_rando,
    });
    const palette_editors = map(offsets, offsets => palette_editor(data, offsets));

    const blend_iter = blend_gen(options.seed);
    each(palette_editors, editor => editor[blend_method](blend_fn, blend_iter));

    // The map rando overworld starts its own blend sequence from the same seed.
    // All colors are computed before any are written, so errors leave the ROM
    // untouched.
    const overworld_colors = map_rando && randomize_overworld
        ? map_rando_overworld_colors(data, options.mode, blend_fn, blend_gen(options.seed))
        : [];

    each(palette_editors, editor => editor.write_to_rom(data));
    each(overworld_colors, ([offset, color]) => le_dw_bytes(color, data, offset));

    if (map_rando)
        fix_checksum(data);

    return rom;
}

// Support for z3-map-rando (https://github.com/blkerby/z3-map-rando), which
// moves the overworld background palettes away from their original offsets.

const map_rando_size = 0x400000;
const map_rando_areas = pc_offset(0xA78000);
const map_rando_asset_banks = [0xD0, 0xFF];

// Hue families: [start, end] of each plateau, in turns. Shades inside one
// plateau get the same roll, so grass, dirt, water etc. each shift as a unit.
// Gaps are blended smoothly.
const hue_families = [[-.06, .03], [.055, .17], [.21, .44], [.48, .70], [.74, .90]];

const map_rando_fixed_offsets = [
    // Backdrops, tower colors and map colors.
    ...color_offsets(pc_offset(0xA09E00), 0xA0),
    ...color_offsets(pc_offset(0xADCA00), 16),
    ...color_offsets(pc_offset(0xCBD000), 512),
    // Overworld sprite colors that match terrain (lifted bushes, rocks).
    ...overworld_offsets.flat().filter(offset => offset >= 0xDD21C && offset <= 0xDD4D0),
];

function pc_offset(snes) { return (((snes >> 16) & 0x7F) << 15) | (snes & 0x7FFF); }

function color_offsets(start, count) { return times(count, i => start + (i * 2)); }

function map_rando_data(rom) {
    const data = rom.length % 1024 === 512 ? rom.subarray(512) : rom;
    if (data.length === 0x100000)
        throw new Error('This is the size of an unrandomized ROM, not a z3-map-rando ROM');
    if (data.length !== map_rando_size)
        throw new Error('Not a z3-map-rando ROM (wrong size)');
    return data;
}

// Follow the area records to every overworld background palette row.
function find_map_rando_rows(rom) {
    const rows = new Set();
    const seen = new Set();

    for (let key = 0; key < 256; key += 1) {
        let entry = pointer(map_rando_areas + (key * 3));
        let previous = -1;
        while (previous !== 0xFF) {
            const state = rom[entry];
            if (state <= previous)
                fail();
            previous = state;
            const record = pointer(entry + 1);
            // Unused keys have an empty record; key $FE only seeds sprite graphics.
            const is_empty = !(rom[record] | rom[record + 1] | rom[record + 2]);
            if (key !== 0xFE && !is_empty && !seen.has(record)) {
                seen.add(record);
                add_rows(pointer_bank_first(pointer(record)));
            }
            entry += 4;
        }
    }
    if (rows.size < 6)
        fail();
    return [...rows];

    function add_rows(offset) {
        for (let row = 0; row < 6; row += 1) {
            if (rom[offset + 3] !== (row + 2) * 16 || rom[offset + 4] !== 16)
                fail();
            rows.add(pointer_bank_first(offset));
            offset += 5;
        }
        if (rom[offset] !== 0)
            fail();
    }

    function pointer(offset) {
        return asset_offset(rom[offset + 2], rom[offset + 1], rom[offset]);
    }

    function pointer_bank_first(offset) {
        return asset_offset(rom[offset], rom[offset + 2], rom[offset + 1]);
    }

    function asset_offset(bank, high, low) {
        const [first, last] = map_rando_asset_banks;
        // Negated so that reads past the end of the ROM fail as well.
        if (!(bank >= first && bank <= last && high >= 0x80))
            fail();
        return pc_offset((bank << 16) | (high << 8) | low);
    }

    function fail() {
        throw new Error('Could not find the overworld colors. This z3-map-rando version may store them differently');
    }
}

// Returns [offset, color] pairs for the whole overworld. Equal colors become
// the same new color everywhere.
function map_rando_overworld_colors(rom, mode, blend_fn, blend_iter) {
    const rows = find_map_rando_rows(rom);
    const offsets = new Set([
        ...rows.flatMap(row => color_offsets(row, 16)),
        ...map_rando_fixed_offsets,
    ]);

    const next_blend = () => {
        const blend = blend_iter.next();
        if (blend.done)
            throw new Error('Reached the end of blend iterator');
        return blend.value;
    };
    const blend_for = mode === 'maseya' || mode === 'classic'
        ? hue_family_blend(mode, next_blend)
        : next_blend;

    const converted = new Map();
    return map([...offsets], offset => [offset, convert(le_dw_value(rom, offset))]);

    function convert(value) {
        // Black and values with the unused high bit set are left alone.
        if (value === 0 || value & 0x8000)
            return value;
        if (!converted.has(value)) {
            const base = color_f(...map([0, 5, 10], shift => ((value >> shift) & 0x1F) / 0x1F));
            const { r, g, b } = blend_fn(base, blend_for(base));
            const [red, green, blue] = map([r, g, b], channel => Math.round(channel * 0x1F));
            converted.set(value, red | (green << 5) | (blue << 10));
        }
        return converted.get(value);
    }
}

// Takes one blend for each hue family, then one for grays, and returns a
// function that picks the blend for a color.
function hue_family_blend(mode, next_blend) {
    const channels = ({ r, g, b }) => [r, g, b];
    const blends = map(hue_families, () => channels(next_blend()));
    const gray = channels(next_blend());

    return color => {
        let hue = color.hue();
        if (hue >= hue_families[0][0] + 1)
            hue -= 1;

        let i = hue_families.length - 1;
        while (i > 0 && hue < hue_families[i][0])
            i -= 1;
        const j = (i + 1) % hue_families.length;
        const end = hue_families[i][1];
        const next_start = hue_families[j][0] + (j === 0 ? 1 : 0);
        const position = ease((hue - end) / (next_start - end));

        const [from, to] = [blends[i], blends[j]];
        const blend = map(from, (value, k) => mix(value, to[k], position));
        if (mode === 'maseya') {
            // The first value is a hue shift, so take the short way around.
            let shift = to[0] - from[0];
            shift -= Math.round(shift);
            blend[0] = (((from[0] + (shift * position)) % 1) + 1) % 1;
        }

        // Near-gray hues are unstable, so grays share their other two values.
        const colorfulness = ease((color.chroma() - .03) / .1);
        for (const k of [1, 2])
            blend[k] = mix(gray[k], blend[k], colorfulness);
        return color_f(...blend);
    };
}

function mix(from, to, position) { return from + ((to - from) * position); }

function ease(position) {
    const t = clamp(position, 0, 1);
    return t * t * (3 - (2 * t));
}

function fix_checksum(rom) {
    rom.set([0xFF, 0xFF, 0, 0], 0x7FDC);
    let sum = 0;
    for (const byte of rom)
        sum = (sum + byte) & 0xFFFF;
    le_dw_bytes(sum ^ 0xFFFF, rom, 0x7FDC);
    le_dw_bytes(sum, rom, 0x7FDE);
}

function* random_blend(seed) {
    const args = seed ? castArray(seed) : [];
    const rnd = random(...args);
    yield* infinite(() => color_f(rnd(), rnd(), rnd()));
}

function* infinite_null() {
    yield* infinite(() => null);
}

function* infinite_black() {
    yield* infinite(() => color_f.black);
}

function* infinite(fn) {
    while (true)
        yield fn();
}
