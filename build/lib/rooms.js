"use strict";
/** The room a satellite stands in: what "the light" means when a request names no room. */
Object.defineProperty(exports, "__esModule", { value: true });
exports.matchRoom = matchRoom;
exports.buildRoomPrompt = buildRoomPrompt;
/**
 * The room of the device list with this name, '' when it has none. The name is typed into a settings table, so upper
 * and lower case, spaces and underscores do not count ("bad_oben" is "Bad Oben").
 *
 * @param name name of the room of the satellite
 * @param rooms names of the rooms of the device list
 */
function matchRoom(name, rooms) {
    const fold = (text) => text
        .toLowerCase()
        .replace(/[\s_-]+/g, ' ')
        .trim();
    const wanted = fold(name);
    return wanted ? (rooms.find(room => fold(room) === wanted) ?? '') : '';
}
/**
 * One line for the user turn of a model (not for the prompt-cached system prompt: every satellite has another room).
 *
 * @param room name of the room of the satellite, '' = unknown
 * @param lang language of the line (de/en/ru)
 */
function buildRoomPrompt(room, lang) {
    if (!room) {
        return '';
    }
    if (lang === 'de') {
        return `Gesprochen im Raum „${room}“: Ist kein Raum genannt, sind die Geräte dieses Raums gemeint.`;
    }
    if (lang === 'ru') {
        return `Сказано в комнате «${room}»: если комната не названа, речь об устройствах этой комнаты.`;
    }
    return `Said in the room "${room}": when no room is named, the devices of this room are meant.`;
}
//# sourceMappingURL=rooms.js.map