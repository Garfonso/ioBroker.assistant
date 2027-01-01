'use strict';
// The ring of an expired timer/alarm on a satellite, and the phrases that silence it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { repeatSound, ringUntilStopped } = require('../../build/lib/ring.js');
const { isRingStop } = require('../../build/lib/nlu.js');

const clip = name => ({ pcm: Buffer.from(name), sampleRate: 16000 });

/** Rings with the given ends of the clips, then it is over. */
async function ring(ends, first = [clip('jingle'), clip('speech')]) {
    const played = [];
    const waits = [];
    const left = [...ends];
    const stopped = await ringUntilStopped({
        first,
        loop: clip('loop'),
        play: async c => {
            played.push(c.pcm.toString());
            return left.shift();
        },
        active: () => left.length > 0 || played.length < ends.length,
        delay: async ms => void waits.push(ms),
    });
    return { stopped, played, waits };
}

test('ring: the sound, the announcement, then the sound again and again', async () => {
    const { stopped, played } = await ring(['played', 'played', 'played', 'played', 'played']);
    assert.deepEqual(played, ['jingle', 'speech', 'loop', 'loop', 'loop']);
    assert.equal(stopped, false, 'its time was over');
});

test('ring: a clip that was interrupted or not played comes again', async () => {
    const { played, waits } = await ring(['played', 'busy', 'busy', 'played', 'failed', 'played', 'played']);
    assert.deepEqual(played, ['jingle', 'speech', 'speech', 'speech', 'loop', 'loop', 'loop']);
    assert.ok(waits[4] > waits[1], 'a satellite that is gone is not asked four times a second');
});

test('ring: stopped on the satellite', async () => {
    const { stopped, played } = await ring(['played', 'stopped', 'played', 'played']);
    assert.equal(stopped, true);
    assert.deepEqual(played, ['jingle', 'speech']);
});

test('repeatSound: as often as it takes, with a pause after each one', () => {
    const second = { pcm: Buffer.alloc(32000, 1), sampleRate: 16000 };
    const { pcm } = repeatSound(second, 5);
    assert.equal(pcm.length, 3 * (32000 + 22400)); // 3 × (1 s + 0.7 s)
    assert.equal(pcm[0], 1);
    assert.equal(pcm[32000], 0);
    assert.equal(repeatSound({ pcm: Buffer.alloc(32000 * 9), sampleRate: 16000 }, 5).pcm.length, 32000 * 9 + 22400);
});

test('isRingStop: stop words and what people say to a ringing timer, no commands for a device', () => {
    for (const s of ['Stop.', 'Halt!', 'Aus.', 'Timer aus', 'Mach den Wecker aus.', 'Wecker bitte ausschalten', 'Weg',
        'Ok, danke.', 'Ja', 'turn off the alarm', 'thank you', 'выключи будильник', 'хватит']) {
        assert.equal(isRingStop(s), true, s);
    }
    for (const s of ['Licht aus', 'Mach das Licht aus', 'Timer 5 Minuten', 'Wie spät ist es?', 'Spiel WDR 2', '', 'den']) {
        assert.equal(isRingStop(s), false, s);
    }
});
