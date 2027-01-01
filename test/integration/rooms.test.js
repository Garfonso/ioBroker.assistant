'use strict';
// Integration test: the room of the satellite — which light "the light" is, and the line the models get.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Nlu } = require('../../build/lib/nlu.js');
const { matchRoom, buildRoomPrompt } = require('../../build/lib/rooms.js');

const device = (name, room, id, type = 'light', controls = { power: `${id}.on` }) => ({
    name,
    room,
    type,
    controls,
    writable: Object.fromEntries(Object.keys(controls).map(key => [key, true])),
    types: Object.fromEntries(Object.keys(controls).map(key => [key, key === 'power' ? 'boolean' : 'number'])),
});

const ROOMS = ['Bad Oben', 'Bad Unten', 'Flur', 'Küche', 'Keller'];
const DEVICES = [
    device('Licht Bad Oben', 'Bad Oben', 'a.bad', 'dimmer', { power: 'a.bad.on', level: 'a.bad.level' }),
    device('Spiegel oben', 'Bad Oben', 'a.mirror'),
    device('Licht Bad Unten', 'Bad Unten', 'a.bad2'),
    device('Treppe unten', 'Flur', 'a.stairs'),
    // one lamp, detected as two devices
    device('Deckenlampe', 'Küche', 'a.kitchen', 'hue', { hue: 'a.kitchen.hue' }),
    device('Deckenlampe', 'Küche', 'a.kitchen', 'rgbSingle', { power: 'a.kitchen.on', color: 'a.kitchen.rgb' }),
    device('Kaffeemaschine', 'Küche', 'a.coffee', 'socket'),
    device('Regal', 'Keller', 'a.shelf'),
    device('Werkbank', 'Keller', 'a.bench'),
];
const states = (here, text) =>
    new Nlu(ROOMS, DEVICES, [], {}, here).parseAll(text).map(i => `${i.action} ${i.stateId || ''}`.trim());

test('"the light" is the one in the room of the satellite', () => {
    assert.deepEqual(states('Bad Oben', 'Licht an.'), ['on a.bad.on']);
    assert.deepEqual(states('Bad Unten', 'Schalt das Licht bitte aus'), ['off a.bad2.on']);
    assert.deepEqual(states('Bad Oben', 'Licht auf 30 Prozent'), ['level a.bad.level']);
    assert.deepEqual(states('Bad Oben', 'Licht hier an'), ['on a.bad.on']);
    assert.deepEqual(states('Bad Oben', 'Ist das Licht an?'), ['query a.bad.on']);
    assert.deepEqual(states('Bad Oben', 'Spiegel aus'), ['off a.mirror.on']);
    assert.deepEqual(states('Bad Oben', 'Licht und Spiegel an'), ['on a.bad.on', 'on a.mirror.on']);
    assert.deepEqual(states('Bad Oben', 'Licht im Bad an'), ['on a.bad.on'], 'the bath it is said in');
});

test('the only lamp of a room is its light, whatever it is called', () => {
    assert.deepEqual(states('Küche', 'Licht an'), ['on a.kitchen.on'], 'the entry with the switch');
    assert.deepEqual(states('Küche', 'light on'), ['on a.kitchen.on']);
    assert.deepEqual(states('Keller', 'Licht an'), [], 'two lamps: the LLM asks');
});

test('a named room or device wins over the room of the satellite', () => {
    assert.deepEqual(states('Bad Oben', 'Licht im Bad unten aus'), ['off a.bad2.on']);
    assert.deepEqual(states('Bad Oben', 'Kaffeemaschine an'), ['on a.coffee.on']);
});

test('a command that says more than the room knows is left to the LLM', () => {
    for (const text of [
        'Licht an der Treppe an',
        'alle Lichter aus',
        'Lichterkette an',
        'Licht im Wintergarten an',
        'Licht heller',
        'Licht in 10 Minuten aus',
        'Heizung an',
        'an',
    ]) {
        assert.deepEqual(states('Bad Oben', text), [], text);
    }
});

test('without a room nothing changes', () => {
    assert.deepEqual(states('', 'Licht an'), []);
    assert.deepEqual(states(undefined, 'Licht an'), []);
});

test('the room of the settings is found in the device list', () => {
    assert.equal(matchRoom('bad_oben', ROOMS), 'Bad Oben');
    assert.equal(matchRoom(' BAD  OBEN ', ROOMS), 'Bad Oben');
    assert.equal(matchRoom('Bad', ROOMS), '');
    assert.equal(matchRoom('', ROOMS), '');
});

test('the models get the room as one line', () => {
    assert.match(buildRoomPrompt('Bad Oben', 'de'), /im Raum „Bad Oben“/);
    assert.match(buildRoomPrompt('Kitchen', 'en'), /in the room "Kitchen"/);
    assert.match(buildRoomPrompt('Кухня', 'ru'), /в комнате «Кухня»/);
    assert.equal(buildRoomPrompt('', 'de'), '');
});
