// Builds a synthetic ROM with the parts of the z3-map-rando layout that the
// randomizer reads. It contains no game data.

export const rom_size = 0x400000;

// File offsets, written out by hand so that they check the address conversion.
export const areas = 0x138000;
export const backdrops = 0x101E00;
export const tower_colors = 0x16CA00;
export const map_colors = 0x25D000;
export const checksum = 0x7FDC;

const bank_d0 = 0x280000;
const states = bank_d0 + 0x0000;
const shared_states = bank_d0 + 0x0100;
const sprite_states = bank_d0 + 0x0200;
export const records = bank_d0 + 0x1000;
export const row_lists = bank_d0 + 0x2000;
export const rows = bank_d0 + 0x3000;

// Three real records: two in the states of area 0, one shared by the others.
// Each has six rows of sixteen colors.
export const record_count = 3;
export const row_offsets = Array.from({ length: record_count * 6 }, (_, i) => rows + i * 32);

// Rows that must never be reached, as only key $FE refers to them.
export const sprite_only_row = rows + 0x800;

export function write_color(rom, offset, value) {
    rom[offset] = value & 0xFF;
    rom[offset + 1] = value >> 8;
}

export function read_color(rom, offset) { return rom[offset] | (rom[offset + 1] << 8); }

export function build_map_rando_rom() {
    const rom = new Uint8Array(rom_size);

    const snes = offset => [offset & 0xFF, 0x80 | ((offset >> 8) & 0x7F), 0x80 | (offset >> 15)];
    const pointer = (at, offset) => rom.set(snes(offset), at);
    const pointer_bank_first = (at, offset) => {
        const [low, high, bank] = snes(offset);
        rom.set([bank, low, high], at);
    };

    function add_record(index, first_row) {
        const record = records + index * 16;
        const list_pointer = records + 0x800 + index * 16;
        const list = row_lists + index * 64;
        pointer(record, list_pointer);
        pointer_bank_first(list_pointer, list);
        for (let row = 0; row < 6; row += 1) {
            pointer_bank_first(list + row * 5, first_row + row * 32);
            rom.set([(row + 2) * 16, 16], list + row * 5 + 3);
        }
        return record;
    }

    function add_states(at, entries) {
        entries.forEach(([state, record], i) => {
            rom[at + i * 4] = state;
            pointer(at + i * 4 + 1, record);
        });
    }

    const [first, second, shared] = [0, 1, 2].map(i => add_record(i, rows + i * 6 * 32));
    const sprite_only = add_record(3, sprite_only_row);
    const empty = records + 0x700;

    add_states(states, [[0, first], [2, second], [0xFF, first]]);
    add_states(shared_states, [[1, empty], [0xFF, shared]]);
    add_states(sprite_states, [[0xFF, sprite_only]]);
    for (let key = 0; key < 256; key += 1) {
        const target = key === 0 ? states : key === 0xFE ? sprite_states : shared_states;
        pointer(areas + key * 3, target);
    }

    // A spread of colors that covers every hue family, grays and gaps.
    let value = 1;
    const next_color = () => (value = (value * 7919 + 4051) % 0x7FFF) + 1;
    const fill = (start, count) => {
        for (let i = 0; i < count; i += 1)
            write_color(rom, start + i * 2, next_color());
    };
    row_offsets.forEach(row => fill(row, 16));
    fill(sprite_only_row, 6 * 16);
    fill(backdrops, 0xA0);
    fill(tower_colors, 16);
    fill(map_colors, 512);

    return rom;
}

export function with_header(rom) {
    const headered = new Uint8Array(rom.length + 512).fill(0xAB, 0, 512);
    headered.set(rom, 512);
    return headered;
}
