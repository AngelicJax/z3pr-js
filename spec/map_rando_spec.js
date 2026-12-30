import with_cases from './with_cases.js';
import chai from 'chai';
const { expect } = chai;

import base from './data/base.json' with { type: 'json' };
import overworld from '../src/offsets/overworld.json' with { type: 'json' };

import color_f from '../src/color_f.js';
import { maseya_blend, classic_blend } from '../src/blends.js';
import { randomize, randomize_copy } from '../src/index.js';

import {
    build_map_rando_rom, with_header, read_color, write_color,
    rom_size, areas, backdrops, tower_colors, map_colors, checksum,
    records, row_lists, row_offsets, sprite_only_row,
} from './map_rando_rom.js';

const black = 0;
const red = 0x001F;
const orange_yellow = 0x02BF;
const green = 0x03E0;
const blue = 0x7C00;
const purple = 0x7C14;
const mid_gray = 0x4210;

const seed = [1, 2, 3];
const all_modes = ['maseya', 'grayscale', 'negative', 'blackout', 'classic', 'dizzy', 'sick', 'puke'];

describe('Map rando support', () => {

    let pristine, rom;

    before(() => { pristine = build_map_rando_rom(); });
    beforeEach(() => { rom = pristine.slice(); });

    const overworld_options = mode => ({ mode, seed, map_rando: true, randomize_overworld: true });
    const recolor = (mode, next_blend) => randomize(rom, overworld_options(mode), next_blend);
    const colors_at = (start, count) =>
        Array.from({ length: count }, (_, i) => read_color(rom, start + i * 2));

    context('finding the overworld colors', () => {

        with_cases({
            'the rows of every area state': () => row_offsets.map(row => [row, 16]),
            'the backdrops': () => [[backdrops, 0xA0]],
            'the tower colors': () => [[tower_colors, 16]],
            'the map colors': () => [[map_colors, 512]],
        }, (name, ranges) => it(`changes ${name}`, () => {
            recolor('negative');
            for (const [start, count] of ranges()) {
                for (let at = start; at < start + count * 2; at += 2) {
                    const value = read_color(pristine, at);
                    expect(read_color(rom, at)).to.equal(value ^ 0x7FFF, `at ${at}`);
                }
            }
        }));

        it('changes the overworld sprite colors that match terrain', () => {
            const in_range = overworld.flat().filter(o => o >= 0xDD21C && o <= 0xDD4D0);
            expect(in_range).to.not.be.empty;
            for (const at of in_range)
                write_color(rom, at, red);
            recolor('negative');
            for (const at of in_range)
                expect(read_color(rom, at)).to.equal(red ^ 0x7FFF, `at ${at}`);
        });

        it('changes nothing else but the checksum', () => {
            recolor('negative');
            const allowed = new Set();
            const allow = (start, count) => {
                for (let i = 0; i < count; i += 1)
                    allowed.add(start + i);
            };
            row_offsets.forEach(row => allow(row, 32));
            allow(backdrops, 0x140);
            allow(tower_colors, 32);
            allow(map_colors, 1024);
            allow(checksum, 4);
            const unexpected = [];
            rom.forEach((byte, i) => {
                if (byte !== pristine[i] && !allowed.has(i))
                    unexpected.push(i);
            });
            expect(unexpected).to.deep.equal([]);
        });

        it('ignores the rows of key $FE', () => {
            recolor('negative');
            expect(rom.slice(sprite_only_row, sprite_only_row + 192))
                .to.deep.equal(pristine.slice(sprite_only_row, sprite_only_row + 192));
        });

        with_cases({
            'a pointer is outside the asset banks': rom => { rom[areas + 2] = 0x80; },
            'a pointer is outside the upper half of its bank': rom => { rom[areas + 1] = 0; },
            'the area states are out of order': rom => { rom[0x280004] = 0; },
            'a row has the wrong position': rom => { rom[row_lists + 3] = 0; },
            'a row has the wrong length': rom => { rom[row_lists + 4] = 8; },
            'a row list has no terminator': rom => { rom[row_lists + 30] = 1; },
            'there are no records': rom => { rom.fill(0, records, records + 0x40); },
        }, (name, damage) => it(`throws and leaves the ROM alone if ${name}`, () => {
            damage(rom);
            const before_call = rom.slice();
            const options = { ...overworld_options('maseya'), randomize_dungeon: true };
            expect(() => randomize(rom, options)).to.throw(/overworld colors/);
            expect(Buffer.compare(rom, before_call)).to.equal(0);
        }));

    });

    context('converting colors', () => {

        with_cases(...all_modes, mode => it(`leaves black and flagged values alone in ${mode} mode`, () => {
            write_color(rom, backdrops, black);
            write_color(rom, backdrops + 2, 0x8000 | red);
            recolor(mode);
            expect(colors_at(backdrops, 2)).to.deep.equal([black, 0x8000 | red]);
        }));

        with_cases(...all_modes, mode => it(`gives equal colors one result everywhere in ${mode} mode`, () => {
            const places = [row_offsets[0], row_offsets[17], backdrops, tower_colors, map_colors];
            for (const at of places)
                write_color(rom, at, green);
            recolor(mode);
            const results = new Set(places.map(at => read_color(rom, at)));
            expect(results.size).to.equal(1);
        }));

        it('sets colors to black in blackout mode', () => {
            recolor('blackout');
            expect(new Set(colors_at(map_colors, 512))).to.deep.equal(new Set([black]));
        });

        it('makes all channels equal in grayscale mode', () => {
            recolor('grayscale');
            for (const value of colors_at(map_colors, 512)) {
                expect(value & 0x1F).to.equal((value >> 5) & 0x1F);
                expect(value & 0x1F).to.equal((value >> 10) & 0x1F);
            }
        });

    });

    context('with blends from next_blend', () => {

        // One blend per hue family, in order, then one for grays.
        const family_blends = [
            [.1, .2, .3], [.3, .4, .9], [.5, .6, .2], [.7, .8, .6], [.9, .1, .4], [.2, .9, .8],
        ];

        with_cases({ maseya: maseya_blend, classic: classic_blend }, (mode, blend_fn) => {

            with_cases(
                ['red', red, 0], ['orange', orange_yellow, 1], ['green', green, 2],
                ['blue', blue, 3], ['purple', purple, 4],
                (name, value, family) => it(`uses the ${name} family's blend in ${mode} mode`, () => {
                    write_color(rom, backdrops, value);
                    recolor(mode, next_blend(family_blends));
                    const expected = blend_fn(to_color(value), color_f(...family_blends[family]));
                    expect(read_color(rom, backdrops)).to.equal(to_value(expected));
                })
            );

            it(`uses the shared blend for grays in ${mode} mode`, () => {
                write_color(rom, backdrops, mid_gray);
                recolor(mode, next_blend(family_blends));
                const [first] = family_blends[0];
                const [, second, third] = family_blends[5];
                const expected = blend_fn(to_color(mid_gray), color_f(first, second, third));
                expect(read_color(rom, backdrops)).to.equal(to_value(expected));
            });

            it(`takes exactly six blends in ${mode} mode`, () => {
                expect(() => recolor(mode, next_blend(family_blends.slice(0, 5))))
                    .to.throw(/end of blend iterator/);
                expect(Buffer.compare(rom, pristine)).to.equal(0);
                expect(() => recolor(mode, next_blend(family_blends))).to.not.throw();
            });

        });

        // The first row holds the first colors to be converted.
        with_cases({
            dizzy: (base, blend) => color_f.from_hcy(blend.hue(), base.chroma(), base.luma()),
            sick: (base, blend) => color_f.from_hcy(blend.hue(), blend.chroma(), base.luma()),
            puke: (base, blend) => blend,
        }, (mode, blend_fn) => it(`takes one blend per distinct color in ${mode} mode`, () => {
            const blends = Array.from({ length: 1000 }, (_, i) =>
                [(i * 7 % 10) / 10, (i * 3 % 10) / 10, (i * 9 % 10) / 10]);
            [red, green, red, blue].forEach((value, i) => write_color(rom, row_offsets[0] + i * 2, value));
            recolor(mode, next_blend(blends));
            const expected = [[red, 0], [green, 1], [red, 0], [blue, 2]].map(([value, i]) =>
                to_value(blend_fn(to_color(value), color_f(...blends[i]))));
            expect(colors_at(row_offsets[0], 4)).to.deep.equal(expected);
        }));

        it('passes the seed to next_blend', () => {
            const seeds = [];
            recolor('maseya', function* (value) {
                seeds.push(value);
                yield* next_blend(family_blends)();
            });
            expect(seeds).to.not.be.empty;
            for (const value of seeds)
                expect(value).to.deep.equal(seed);
        });

    });

    context('with a seed', () => {

        with_cases('maseya', 'classic', 'dizzy', 'sick', 'puke', mode => {

            it(`repeats its results in ${mode} mode`, () => {
                const again = randomize_copy(rom, overworld_options(mode));
                recolor(mode);
                expect(Buffer.compare(rom, again)).to.equal(0);
            });

            it(`depends on the seed in ${mode} mode`, () => {
                const other = randomize_copy(rom, { ...overworld_options(mode), seed: [4, 5, 6] });
                recolor(mode);
                expect(Buffer.compare(rom, other)).to.not.equal(0);
            });

        });

        it('accepts a single number', () => {
            expect(() => randomize(rom, { ...overworld_options('maseya'), seed: 5 })).to.not.throw();
            expect(Buffer.compare(rom, pristine)).to.not.equal(0);
        });

    });

    context('handling the ROM', () => {

        it('modifies and returns the given ROM', () => {
            expect(recolor('maseya')).to.equal(rom);
            expect(Buffer.compare(rom, pristine)).to.not.equal(0);
        });

        it('leaves the original alone with randomize_copy', () => {
            const copy = randomize_copy(rom, overworld_options('maseya'));
            expect(copy).to.not.equal(rom);
            expect(Buffer.compare(rom, pristine)).to.equal(0);
            expect(Buffer.compare(copy, pristine)).to.not.equal(0);
        });

        it('does nothing in none mode', () => {
            recolor('none');
            expect(Buffer.compare(rom, pristine)).to.equal(0);
        });

        it('writes a valid checksum', () => {
            recolor('maseya');
            const sum = rom.reduce((total, byte) => (total + byte) & 0xFFFF, 0);
            expect(read_color(rom, checksum + 2)).to.equal(sum);
            expect(read_color(rom, checksum)).to.equal(sum ^ 0xFFFF);
        });

        it('keeps a copier header and recolors the data after it', () => {
            const headered = with_header(rom);
            const options = { ...overworld_options('maseya'), randomize_dungeon: true };
            expect(randomize(headered, options)).to.equal(headered);
            randomize(rom, options);
            expect(Buffer.compare(headered, with_header(rom))).to.equal(0);
        });

        with_cases(
            [0x100000, /unrandomized/], [0x200000, /wrong size/], [rom_size + 1, /wrong size/],
            (size, message) => it(`rejects a ROM of ${size} bytes`, () => {
                expect(() => randomize(new Uint8Array(size), overworld_options('maseya'))).to.throw(message);
            })
        );

    });

    context('with the other options', () => {

        // Writes the known vanilla colors of a subset into the ROM.
        function add_subset(subset) {
            const { raw = {}, oam = {} } = base[subset];
            for (const [offset, bytes] of [...Object.entries(raw), ...Object.entries(oam)])
                rom.set(bytes, Number(offset));
        }

        with_cases('dungeon', 'sword', 'shield',
        subset => it(`changes ${subset} data as it does without map_rando`, () => {
            add_subset(subset);
            const options = { mode: 'maseya', seed, [`randomize_${subset}`]: true };
            const expected = randomize_copy(rom, options);
            const input = rom.slice();
            randomize(rom, { ...options, map_rando: true });
            expect(Buffer.compare(input, expected)).to.not.equal(0);
            // Only the checksum may differ.
            rom.set(expected.slice(checksum, checksum + 4), checksum);
            expect(Buffer.compare(rom, expected)).to.equal(0);
        }));

        it('gives each part the same colors alone or together', () => {
            add_subset('dungeon');
            const both = randomize_copy(rom, { ...overworld_options('maseya'), randomize_dungeon: true });
            recolor('maseya');
            randomize(rom, { mode: 'maseya', seed, map_rando: true, randomize_dungeon: true });
            expect(Buffer.compare(rom, both)).to.equal(0);
        });

        it('leaves the overworld alone without randomize_overworld', () => {
            randomize(rom, { mode: 'negative', map_rando: true });
            rom.set(pristine.slice(checksum, checksum + 4), checksum);
            expect(Buffer.compare(rom, pristine)).to.equal(0);
        });

        it('leaves map rando colors and the checksum alone without map_rando', () => {
            randomize(rom, { mode: 'negative', randomize_overworld: true });
            expect(colors_at(map_colors, 512))
                .to.deep.equal(Array.from({ length: 512 }, (_, i) => read_color(pristine, map_colors + i * 2)));
            expect(rom.slice(checksum, checksum + 4)).to.deep.equal(pristine.slice(checksum, checksum + 4));
        });

    });

    function next_blend(source) {
        return function* () {
            for (const args of source)
                yield color_f(...args);
        };
    }

    function to_color(value) {
        return color_f(...[0, 5, 10].map(shift => ((value >> shift) & 0x1F) / 0x1F));
    }

    function to_value({ r, g, b }) {
        const [red, green, blue] = [r, g, b].map(channel => Math.round(channel * 0x1F));
        return red | (green << 5) | (blue << 10);
    }

});
