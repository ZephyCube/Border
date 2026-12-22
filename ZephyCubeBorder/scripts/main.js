import { tagged } from "./style.js";
import {
    world, system, GameMode, ItemStack, Player, ScriptEventSource,
    CommandPermissionLevel, CustomCommandStatus, CustomCommandParamType
} from '@minecraft/server';
import { defineModules } from './modules.js';
import { announcePerms, audit } from './registry.js';

// ZephyCube Border: square world border per dimension. Stable API only.
// Always on: players outside the border are teleported back inside (except players with the bypass tag), and the
// world spawn is kept loaded with a ticking area.
// Modules (/zc:bordermodules opens a menu of categories, then their switches; /zc:bordermodules <module> off also works):
const on = defineModules("wb", "zc:bordermodules", "Border", [
    { key: "wall", category: "Display", name: "Particle wall", label: "blue particle wall near the edge" },
    { key: "build", category: "Protection", name: "No building beyond the border", label: "no placing or breaking blocks beyond the border" },
    { key: "pearls", category: "Protection", name: "No ender pearls beyond the border", label: "ender pearls beyond the border are removed" },
    { key: "barrier_pearls", category: "Protection", name: "No ender pearls through barriers", label: "ender pearls cannot pass through barrier blocks" },
    { key: "shrink", category: "Events", name: "Shrinking border event", label: "/zc:bordershrink start <end radius> <minutes>: the border closes in over time with countdown titles (stop, status)" },
]);
// permissions shown in /zc:perms (Essentials)
announcePerms("Border", [{ tag: "zc:border_bypass", bit: 8, label: "Border bypass: can cross the world border" }]);
const KEY = "wb:cfg";
const BYPASS_TAG = "zc:border_bypass";
const PUSH_IN = 2;          // blocks inside the edge a pushed player lands
const WALL_RANGE = 12;      // particle wall shows within this many blocks of an edge
const WARN_COOLDOWN = 60;   // ticks between chat warnings per player

// Default: 10,000 blocks in every direction from 0,0 in the Overworld and End, 1,250 in the
// Nether (1 Nether block = 8 Overworld blocks, so it covers the same area as the Overworld border).
const DEFAULT_RADIUS = 10000;
const NETHER_RADIUS = 1250;
const defaultCfg = () => ({
    "minecraft:overworld": { x: 0, z: 0, r: DEFAULT_RADIUS },
    "minecraft:nether": { x: 0, z: 0, r: NETHER_RADIUS },
    "minecraft:the_end": { x: 0, z: 0, r: DEFAULT_RADIUS },
});
// Defaults saved by earlier versions. A world still on exactly one of these gets the current default.
const OLD_DEFAULTS = [
    JSON.stringify({ "minecraft:overworld": { x: 0, z: 0, r: 35000 } }), // before 1.1.4
    JSON.stringify({ "minecraft:overworld": { x: 0, z: 0, r: 10000 }, "minecraft:nether": { x: 0, z: 0, r: 10000 }, "minecraft:the_end": { x: 0, z: 0, r: 10000 } }), // 1.1.4
];
let cfg = defaultCfg(); // used until the saved value is read
// world properties cannot be read during early execution, so load on the first tick
system.run(() => {
    const stored = world.getDynamicProperty(KEY);
    if (stored === undefined || OLD_DEFAULTS.includes(stored)) {
        // first run, or a world still on an old default
        cfg = defaultCfg();
        try { world.setDynamicProperty(KEY, JSON.stringify(cfg)); } catch { }
    } else {
        try { cfg = JSON.parse(stored) || {}; } catch { cfg = {}; }
    }
});
const save = () => { try { world.setDynamicProperty(KEY, JSON.stringify(cfg)); } catch (e) { console.warn(`[Border] save failed: ${e}`); } };

const lastWarn = new Map();
const DIM_NAMES = { "minecraft:overworld": "Overworld", "minecraft:nether": "Nether", "minecraft:the_end": "End" };

// The border covers the block columns from center - r to center + r (size 2r + 1). Player and entity positions are
// floats, so they are checked by the block column they are in.
const outside = (b, x, z) => Math.abs(Math.floor(x) - b.x) > b.r || Math.abs(Math.floor(z) - b.z) > b.r;
const clampIn = (v, c, r) => Math.min(c + r + 1 - PUSH_IN, Math.max(c - r + PUSH_IN, v));
const DIR = { Up: [0, 1, 0], Down: [0, -1, 0], North: [0, 0, -1], South: [0, 0, 1], East: [1, 0, 0], West: [-1, 0, 0] };


// Bypass/alert tags: the single tag (e.g. zc:border_bypass) or the AdminTools bitmask tag zc:p.<hex> (bit 8 = border_bypass).
function hasPermTag(player, key, bit) {
    if (player.hasTag("zc:" + key)) return true;
    for (const t of player.getTags()) {
        if (t.startsWith("zc:p.")) return ((parseInt(t.slice(5), 16) >> bit) & 1) === 1;
    }
    return false;
}
function exempt(player) {
    try {
        if (hasPermTag(player, "border_bypass", 8)) return true;
        return player.getGameMode() === GameMode.Spectator;
    } catch { return true; }
}

// ---- commands: /zc:border <set|center|off|status> [a] [b]
system.beforeEvents.startup.subscribe((init) => {
    const reg = init.customCommandRegistry;
    reg.registerEnum("zc:borderaction", ["set", "center", "off", "status"]);
    reg.registerCommand({
        name: "zc:border",
        description: "World border: set <radius> | center [x z] | off | status (current dimension)",
        permissionLevel: CommandPermissionLevel.GameDirectors,
        cheatsRequired: false,
        mandatoryParameters: [{ name: "zc:borderaction", type: CustomCommandParamType.Enum }],
        optionalParameters: [
            { name: "a", type: CustomCommandParamType.Integer },
            { name: "b", type: CustomCommandParamType.Integer }
        ]
    }, (origin, action, a, b) => {
        const src = origin.sourceEntity instanceof Player ? origin.sourceEntity : (origin.initiator instanceof Player ? origin.initiator : null);
        const dimId = src ? src.dimension.id : (origin.sourceBlock?.dimension?.id ?? origin.sourceEntity?.dimension?.id ?? "minecraft:overworld");
        const name = DIM_NAMES[dimId] ?? dimId;
        const cur = cfg[dimId];
        const say = (m) => ({ status: CustomCommandStatus.Success, message: `§7[§e!§7] §f${m}` });
        const fail = (m) => ({ status: CustomCommandStatus.Failure, message: `§7[§e!§7] §c${m}` });
        switch (action) {
            case "set": {
                if (a === undefined || a < 16) return fail("Usage: /zc:border set <radius, min 16>");
                const c = cur ?? { x: src ? Math.floor(src.location.x) : 0, z: src ? Math.floor(src.location.z) : 0, r: a };
                c.r = a;
                delete c.shrink; // a running shrink event would overwrite the new radius a second later
                cfg[dimId] = c; save();
                audit(src, "set the border", name, `radius ${a}, center ${c.x}, ${c.z}`);
                return say(`${name}: radius ${a} (size ${a * 2 + 1}) centered on ${c.x}, ${c.z}.`);
            }
            case "center": {
                const x = a ?? (src ? Math.floor(src.location.x) : 0);
                const z = b ?? (src ? Math.floor(src.location.z) : 0);
                const c = cur ?? { x, z, r: 0 };
                c.x = x; c.z = z;
                if (!c.r) return fail("Set a radius first: /zc:border set <radius>");
                cfg[dimId] = c; save();
                audit(src, "moved the border center", name, `center ${x}, ${z}, radius ${c.r}`);
                return say(`${name}: center ${x}, ${z}, radius ${c.r}.`);
            }
            case "off":
                delete cfg[dimId]; save();
                audit(src, "removed the border", name);
                return say(`${name}: border removed.`);
            default:
                return say(cur ? `${name}: center ${cur.x}, ${cur.z}, radius ${cur.r} (x ${cur.x - cur.r} to ${cur.x + cur.r}, z ${cur.z - cur.r} to ${cur.z + cur.r}).` : `${name}: no border.`);
        }
    });
});

// ---- shrinking border event: /zc:bordershrink start <end radius> <minutes> | stop | status
// The border of the staff member's dimension moves from its current radius to <end radius> over <minutes>, one step a
// second. Players caught outside are pushed in like always. Everyone in that dimension gets a title at the start and
// end, chat warnings with the time left, and an action bar line when they are within 40 blocks of the edge.
// The event is saved with the border (cfg[dim].shrink), so it carries on after a restart; turning the module off
// freezes it where it is until the module is on again.
const SHRINK_WARN = [600, 300, 120, 60, 30, 10, 5, 4, 3, 2, 1]; // seconds left that get a chat line
const fmtTime = (s) => (s >= 60 ? `${Math.floor(s / 60)}m${s % 60 ? ` ${s % 60}s` : ""}` : `${s}s`);
function dimPlayers(dimId) { return world.getAllPlayers().filter((p) => { try { return p.dimension.id === dimId; } catch { return false; } }); }
function shrinkTell(dimId, text, title, sub) {
    for (const p of dimPlayers(dimId)) {
        try { p.sendMessage(tagged(text)); } catch { }
        if (title) { try { p.onScreenDisplay.setTitle(title, { subtitle: sub ?? "", fadeInDuration: 10, stayDuration: 60, fadeOutDuration: 20 }); } catch { } }
    }
}
system.runInterval(() => {
    const now = Date.now();
    let changed = false;
    for (const [dimId, b] of Object.entries(cfg)) {
        const s = b?.shrink;
        if (!s) continue;
        // module turned off during an event: s.frozen (saved, so a restart keeps it) is when, so the time left is kept
        if (!on("shrink")) { if (!s.frozen) { s.frozen = now; save(); } continue; }
        if (s.frozen) { const d = now - s.frozen; s.start += d; s.end += d; delete s.frozen; save(); }
        const t = Math.min(1, Math.max(0, (now - s.start) / (s.end - s.start)));
        const r = Math.round(s.from + (s.to - s.from) * t);
        if (r !== b.r) { b.r = r; changed = true; }
        const left = Math.max(0, Math.ceil((s.end - now) / 1000));
        if (SHRINK_WARN.includes(left) && s.warned !== left) {
            s.warned = left;
            shrinkTell(dimId, `§cThe border is closing: radius §f${b.r}§c, reaching §f${s.to}§c in §f${fmtTime(left)}§c.`, left <= 5 ? `§c${left}` : undefined);
        }
        const speed = Math.abs(s.from - s.to) / Math.max(1, (s.end - s.start) / 1000);
        for (const p of dimPlayers(dimId)) {
            try {
                const { x, z } = p.location;
                const toEdge = b.r - Math.max(Math.abs(Math.floor(x) - b.x), Math.abs(Math.floor(z) - b.z));
                if (toEdge <= 40) p.onScreenDisplay.setActionBar(`§cBorder ${toEdge <= 0 ? "here" : `${toEdge} blocks away`} §7- closing ${speed.toFixed(speed < 1 ? 2 : 1)} blocks/s, ${fmtTime(left)} left`);
            } catch { }
        }
        if (t >= 1) {
            b.r = s.to;
            delete b.shrink;
            changed = true;
            shrinkTell(dimId, `§aThe border stopped closing at radius §f${b.r}§a.`, "§aBorder stopped", `Radius ${b.r}`);
        }
    }
    if (changed && (system.currentTick % 200 < 20 || !Object.values(cfg).some((b) => b?.shrink))) save();
}, 20);
system.beforeEvents.startup.subscribe((init) => {
    const reg = init.customCommandRegistry;
    reg.registerEnum("zc:bordershrinkaction", ["start", "stop", "status"]);
    reg.registerCommand({
        name: "zc:bordershrink",
        description: "Shrinking border event: start <end radius> <minutes> | stop | status (current dimension)",
        permissionLevel: CommandPermissionLevel.GameDirectors,
        cheatsRequired: false,
        mandatoryParameters: [{ name: "zc:bordershrinkaction", type: CustomCommandParamType.Enum }],
        optionalParameters: [
            { name: "radius", type: CustomCommandParamType.Integer },
            { name: "minutes", type: CustomCommandParamType.Float }
        ]
    }, (origin, action, radius, minutes) => {
        const src = origin.sourceEntity instanceof Player ? origin.sourceEntity : (origin.initiator instanceof Player ? origin.initiator : null);
        const dimId = src ? src.dimension.id : (origin.sourceBlock?.dimension?.id ?? "minecraft:overworld");
        const name = DIM_NAMES[dimId] ?? dimId;
        const say = (m) => ({ status: CustomCommandStatus.Success, message: `§7[§e!§7] §f${m}` });
        const fail = (m) => ({ status: CustomCommandStatus.Failure, message: `§7[§e!§7] §c${m}` });
        if (!on("shrink")) return fail("The shrinking border event is turned off. Turn it on with /zc:modules Border shrink on");
        const b = cfg[dimId];
        if (action === "status") {
            if (!b?.shrink) return say(`${name}: no shrinking border event${b ? ` (radius ${b.r})` : ""}.`);
            const left = Math.max(0, Math.ceil((b.shrink.end - Date.now()) / 1000));
            return say(`${name}: radius ${b.r}, closing to ${b.shrink.to}, ${fmtTime(left)} left.`);
        }
        if (action === "stop") {
            if (!b?.shrink) return fail(`${name}: no shrinking border event to stop.`);
            system.run(() => {
                delete b.shrink; save();
                shrinkTell(dimId, `§eThe border stopped closing at radius §f${b.r}§e.`, "§eBorder stopped", `Radius ${b.r}`);
            });
            audit(src ?? origin.initiator, "stopped the shrinking border", name, `radius ${b.r}`);
            return say(`${name}: shrinking stopped at radius ${b.r}.`);
        }
        if (!b?.r) return fail("Set a border first: /zc:border set <radius>");
        if (radius === undefined || minutes === undefined) return fail("Usage: /zc:bordershrink start <end radius> <minutes>");
        if (radius < 16 || radius >= b.r) return fail(`The end radius must be at least 16 and smaller than the current radius (${b.r}).`);
        if (!(minutes >= 0.5 && minutes <= 1440)) return fail("Minutes: 0.5 to 1440.");
        const start = Date.now();
        system.run(() => {
            b.shrink = { from: b.r, to: radius, start, end: start + minutes * 60000 };
            save();
            shrinkTell(dimId, `§cThe border starts closing: radius §f${b.r}§c to §f${radius}§c over §f${fmtTime(Math.round(minutes * 60))}§c.`, "§cThe border is closing", `${b.r} → ${radius} in ${fmtTime(Math.round(minutes * 60))}`);
        });
        audit(src ?? origin.initiator, "started a shrinking border", name, `radius ${b.r} to ${radius} over ${minutes} min`);
        return say(`${name}: the border closes from ${b.r} to ${radius} over ${fmtTime(Math.round(minutes * 60))}.`);
    });
});

// A player pushed back lands at the same height. If that spot is inside blocks (a player far outside, or the border
// was made smaller), move up to the first spot with room for a player, so nobody suffocates in a wall.
const passable = (blk) => !blk || blk.isAir || blk.isLiquid;
function safeY(dim, x, y, z) {
    try {
        const top = dim.heightRange.max - 2;
        for (let ty = Math.floor(y), n = 0; ty <= top && n < 64; ty++, n++) {
            const feet = dim.getBlock({ x: Math.floor(x), y: ty, z: Math.floor(z) });
            if (feet === undefined) return y; // chunk not loaded: keep the height
            if (passable(feet) && passable(feet.above())) return ty === Math.floor(y) ? y : ty;
        }
    } catch { }
    return y;
}

// ---- enforcement: players outside are always teleported back inside. Only the bypass tag exempts a player.
const canPassBorder = (player) => { try { return hasPermTag(player, "border_bypass", 8); } catch { return true; } };
system.runInterval(() => {
    for (const player of world.getAllPlayers()) {
        try {
            if (!player.isValid) continue;
            const b = cfg[player.dimension.id];
            if (!b || canPassBorder(player)) continue;
            const { x, y, z } = player.location;
            if (!outside(b, x, z)) continue;
            const nx = clampIn(x, b.x, b.r);
            const nz = clampIn(z, b.z, b.r);
            player.teleport({ x: nx, y: safeY(player.dimension, nx, y, nz), z: nz }, { dimension: player.dimension, keepVelocity: false });
            const now = system.currentTick;
            if (now - (lastWarn.get(player.id) ?? -999) >= WARN_COOLDOWN) {
                lastWarn.set(player.id, now);
                player.sendMessage(tagged("§cYou cannot go beyond the world border."));
            }
        } catch (e) { /* player left or chunk not ready */ }
    }
}, 4);

// ---- particle wall near the edge
system.runInterval(() => {
    if (!on("wall")) return;
    for (const player of world.getAllPlayers()) {
        try {
            const dim = player.dimension;
            const b = cfg[dim.id];
            if (!b) continue;
            const { x, y, z } = player.location;
            const edges = [
                { axis: "x", pos: b.x - b.r, d: x - (b.x - b.r) },
                { axis: "x", pos: b.x + b.r + 1, d: (b.x + b.r + 1) - x },
                { axis: "z", pos: b.z - b.r, d: z - (b.z - b.r) },
                { axis: "z", pos: b.z + b.r + 1, d: (b.z + b.r + 1) - z }
            ];
            for (const e of edges) {
                if (e.d < -2 || e.d > WALL_RANGE) continue;
                const along = e.axis === "x" ? z : x;
                for (let t = -8; t <= 8; t += 2) {
                    for (let h = -2; h <= 4; h += 2) {
                        const loc = e.axis === "x"
                            ? { x: e.pos, y: y + h, z: along + t }
                            : { x: along + t, y: y + h, z: e.pos };
                        try { dim.spawnParticle("minecraft:blue_flame_particle", loc); } catch { }
                    }
                }
            }
        } catch { }
    }
}, 10);

// ---- nothing placed / broken / pearled beyond the border
world.beforeEvents.playerBreakBlock.subscribe((ev) => {
    if (!on("build")) return;
    const b = cfg[ev.player.dimension.id];
    if (!b || exempt(ev.player)) return;
    const l = ev.block.location;
    if (outside(b, l.x, l.z)) {
        ev.cancel = true;
        system.run(() => { try { ev.player.sendMessage(tagged("§cYou cannot build beyond the world border.")); } catch { } });
    }
});

// Harvest (Vein Miner, Tree Capitator) and Harvest Hammers break extra blocks by script, which the event above never
// sees: they ask here first (see claims.js in those packs). "1" = the player may break that block.
const breakReady = () => { try { system.sendScriptEvent("zc:breakcheck_ready", "border"); } catch { } };
system.run(breakReady);
system.afterEvents.scriptEventReceive.subscribe((ev) => {
    if (ev.sourceType !== ScriptEventSource.Server) return; // only scripts, never /scriptevent
    if (ev.id === "zc:breakcheck_ping") { breakReady(); return; }
    if (ev.id !== "zc:breakcheck") return;
    try {
        const m = JSON.parse(ev.message), p = world.getEntity(m.p), b = cfg[m.d];
        const free = !!p && (!on("build") || !b || exempt(p));
        const ok = m.b.map(([x, , z]) => (free || (p && !outside(b, x, z)) ? "1" : "0")).join("");
        system.sendScriptEvent("zc:breakcheck_reply", JSON.stringify({ i: m.i, from: "border", ok }));
    } catch { }
}, { namespaces: ["zc"] });

// Placing (blocks, buckets, flint and steel, bone meal...) is stopped before it happens, so nothing is lost. A held item
// used on a block beyond the border, or on a face whose neighbour is beyond it, is cancelled.
world.beforeEvents.playerInteractWithBlock.subscribe((ev) => {
    if (!on("build") || !ev.itemStack) return;
    try {
        const b = cfg[ev.player.dimension.id];
        if (!b || exempt(ev.player)) return;
        const l = ev.block.location;
        const d = DIR[ev.blockFace] ?? [0, 0, 0];
        if (!outside(b, l.x, l.z) && !outside(b, l.x + d[0], l.z + d[2])) return;
        ev.cancel = true;
        if (ev.isFirstEvent) {
            const p = ev.player;
            system.run(() => { try { p.sendMessage(tagged("§cYou cannot build beyond the world border.")); } catch { } });
        }
    } catch { }
});

// Fallback for anything placed anyway: the block is removed and given back as the item it drops when picked.
world.afterEvents.playerPlaceBlock.subscribe((ev) => {
    if (!on("build")) return;
    const player = ev.player;
    const b = cfg[player.dimension.id];
    if (!b || exempt(player)) return;
    const l = ev.block.location;
    if (!outside(b, l.x, l.z)) return;
    let item;
    try { item = ev.block.getItemStack(1); } catch { }
    if (!item) { try { item = new ItemStack(ev.block.typeId, 1); } catch { } }
    const creative = (() => { try { return player.getGameMode() === GameMode.Creative; } catch { return false; } })();
    const dim = ev.block.dimension;
    const loc = { x: l.x, y: l.y, z: l.z };
    const pid = player.id;
    system.run(() => {
        try { dim.getBlock(loc)?.setType("minecraft:air"); } catch { }
        try {
            const p = world.getAllPlayers().find(q => q.id === pid);
            if (p) {
                if (item && !creative) {
                    const left = p.getComponent("inventory")?.container?.addItem(item);
                    if (left) p.dimension.spawnItem(left, p.location); // inventory full: drop it at the player
                }
                p.sendMessage(tagged("§cYou cannot build beyond the world border."));
            }
        } catch { }
    });
});

system.runInterval(() => {
    if (!on("pearls")) return;
    for (const dimId of Object.keys(cfg)) {
        const b = cfg[dimId];
        try {
            const dim = world.getDimension(dimId);
            for (const e of dim.getEntities({ type: "minecraft:ender_pearl" })) {
                try {
                    const { x, z } = e.location;
                    if (!outside(b, x, z)) continue;
                    let owner;
                    try { owner = e.getComponent("minecraft:projectile")?.owner; } catch { }
                    if (owner?.typeId === "minecraft:player" && owner.isValid && exempt(owner)) continue;
                    e.remove();
                } catch { }
            }
        } catch { }
    }
}, 10);

world.afterEvents.playerLeave.subscribe((ev) => { lastWarn.delete(ev.playerId); });

// ---- World spawn stays loaded (ticking area), so spawn holograms / leaderboards keep updating with nobody near ----
// Always on: Bedrock does not keep the spawn chunks loaded by itself (unlike Java), only a ticking area does.
const SPAWN_AREA = { name: "zc_spawn", radiusChunks: 2 };     // circle radius 1-4 chunks
const SPAWN_KEY = "wb:spawnarea";
function keepSpawnLoaded() {
    try {
        const s = world.getDefaultSpawnLocation();
        const dim = world.getDimension("minecraft:overworld");
        // a spawn that was never set has y 32767 (meaning "find the ground"): use a height inside the world
        const sy = Math.min(dim.heightRange.max - 1, Math.max(dim.heightRange.min, Math.floor(s.y)));
        const at = `${Math.floor(s.x)},${Math.floor(s.z)}`;
        // the world spawn was moved (/setworldspawn): drop the old area, it cannot be added again under the same name
        const was = world.getDynamicProperty(SPAWN_KEY);
        if (was !== at) { try { dim.runCommand(`tickingarea remove ${SPAWN_AREA.name}`); } catch { } }
        try { world.setDynamicProperty(SPAWN_KEY, at); } catch { }
        const cmd = `tickingarea add circle ${Math.floor(s.x)} ${sy} ${Math.floor(s.z)} ${SPAWN_AREA.radiusChunks} ${SPAWN_AREA.name} true`;
        try {
            const r = dim.runCommand(cmd);
            if ((r?.successCount ?? 0) >= 1) console.warn(`[Border] Spawn area ${SPAWN_AREA.name} added at ${Math.floor(s.x)}, ${Math.floor(s.z)} (radius ${SPAWN_AREA.radiusChunks} chunks).`);
        } catch { /* it exists already, or no free ticking area slot: nothing to do */ }
    } catch (e) { console.warn(`[Border] Spawn area failed: ${e}`); }
}
system.runTimeout(keepSpawnLoaded, 100);                 // after startup
system.runInterval(keepSpawnLoaded, 20 * 60 * 30);       // every 30 min, in case someone removed it or the spawn moved

// ---- Ender pearls cannot pass through barrier blocks ----
// Pearls are followed tick by tick (only while one is in the air). The line between the last and the new position is checked
// every 0.35 blocks, so a fast pearl cannot skip a one-block-thick barrier. Two cases:
//  1. the pearl is still flying when it is seen behind / inside a barrier: it is removed before it can teleport anyone;
//  2. the pearl lands in the same tick it passes the barrier (nobody sees it in between): the hit event checks the line from the
//     last seen position to the hit point, and if a barrier is on it the thrower is sent back to where they were.
// In both cases the thrower gets the pearl back (not in creative).
const PEARL = "minecraft:ender_pearl";
const BARRIER = "minecraft:barrier";
const pearls = new Map();      // entity id -> { e, last:{x,y,z}, owner, ownerLast:{x,y,z}, dimId }

world.afterEvents.entitySpawn.subscribe((ev) => {
    try {
        const e = ev.entity;
        if (!on("barrier_pearls") || e.typeId !== PEARL || pearls.size > 100) return;
        const l = e.location;
        const rec = { e, last: { x: l.x, y: l.y, z: l.z }, owner: null, ownerLast: null, dimId: e.dimension.id };
        try { rec.owner = e.getComponent("minecraft:projectile")?.owner ?? null; } catch { }
        if (rec.owner) { try { const o = rec.owner.location; rec.ownerLast = { x: o.x, y: o.y, z: o.z }; } catch { } }
        pearls.set(e.id, rec);
    } catch { }
});

function crossesBarrier(dim, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const steps = Math.max(1, Math.ceil(len / 0.35));
    for (let i = 0; i <= steps; i++) {
        const f = i / steps;
        let blk;
        try { blk = dim.getBlock({ x: Math.floor(a.x + dx * f), y: Math.floor(a.y + dy * f), z: Math.floor(a.z + dz * f) }); } catch { continue; }
        if (blk?.typeId === BARRIER) return true;
    }
    return false;
}

function giveBack(owner) {
    try {
        if (owner?.typeId === "minecraft:player" && owner.isValid) {
            if (String(owner.getGameMode()).toLowerCase() !== "creative") owner.getComponent("inventory")?.container?.addItem(new ItemStack(PEARL, 1));
            owner.sendMessage(tagged("§cEnder pearls cannot pass through barriers."));
        }
    } catch { }
}

system.runInterval(() => {
    if (!pearls.size) return;
    if (!on("barrier_pearls")) { pearls.clear(); return; }
    for (const [id, p] of pearls) {
        try {
            const e = p.e;
            if (!e.isValid) { pearls.delete(id); continue; }
            if (!p.owner) { try { p.owner = e.getComponent("minecraft:projectile")?.owner ?? null; } catch { } }
            const now = e.location;
            if (crossesBarrier(e.dimension, p.last, now)) {
                try { e.remove(); } catch { }
                pearls.delete(id);
                giveBack(p.owner);
                continue;
            }
            p.last = { x: now.x, y: now.y, z: now.z };
            if (p.owner) { try { if (p.owner.isValid) { const o = p.owner.location; p.ownerLast = { x: o.x, y: o.y, z: o.z }; } } catch { } }
        } catch { pearls.delete(id); }
    }
}, 1);

function onPearlHit(ev) {
    if (!on("barrier_pearls")) return;
    try {
        const proj = ev.projectile;
        if (proj.typeId !== PEARL) return;
        const rec = pearls.get(proj.id);
        pearls.delete(proj.id);
        if (!rec) return;
        const hit = ev.location ?? ev.hitVector ?? proj.location;
        if (!crossesBarrier(proj.dimension, rec.last, hit)) return;
        const owner = rec.owner ?? ev.source;
        const back = rec.ownerLast;
        const dim = world.getDimension(rec.dimId);
        const undo = () => { try { if (owner?.isValid && back) owner.teleport(back, { dimension: dim }); } catch { } };
        system.runTimeout(undo, 1);          // after the pearl has teleported the thrower
        system.runTimeout(undo, 4);          // again in case the first one ran before it
        system.runTimeout(() => giveBack(owner), 1);
    } catch { }
}
world.afterEvents.projectileHitBlock.subscribe(onPearlHit);
world.afterEvents.projectileHitEntity.subscribe(onPearlHit);
