<p align="center"><img src="logo.png" alt="ZephyCube" width="160"></p>

# ZephyCubeBorder v1.7.4

Square world border per dimension. Stable Script API only.

> [!NOTE]
> This add-on is built for, and tuned specifically for, [WhitemaneSMP](https://whitemane.fun/). Every feature is a separate module: run `/zc:bordermodules` to open a menu where you can turn off anything you do not need (or use `/zc:bordermodules <module> off`).

Chat messages from this add-on read `[!] Message` (no add-on name in front, since 1.7.1).

## Install

Download `ZephyCubeBorder-v1.7.4-BP.mcaddon` (behavior pack; this add-on has no resource pack) or `ZephyCubeBorder-v1.7.4.mcpack` from the Releases page and open it. Or install by hand: copy the `ZephyCubeBorder` folder into your world's `behavior_packs` folder and add its `uuid` and `version` (from `manifest.json`) to the world's `world_behavior_packs.json`. Needs Minecraft 1.26.70 or newer (since 1.6.0), `@minecraft/server` 2.8.0 and `@minecraft/server-ui` 2.4.0.

## Always on
* **Border enforcement:** a player outside the border is teleported back inside (2 blocks in, moved up out of any blocks it would land in) with a chat warning. Only players with the bypass tag (see Tags) can cross it; this includes spectators and operators without the tag.
* **Spawn kept loaded:** a 2-chunk ticking area (`zc_spawn`) at world spawn, re-checked every 30 min (moved if the world spawn was moved). Bedrock does not keep spawn chunks loaded on its own, so this keeps spawn holograms, leaderboards and farms running with nobody nearby.

## Features (modules)
`/zc:bordermodules` opens a menu of categories (Display, Protection); pick one to get an On and an Off button side by side for each switch, applied as soon as you tap (from the console it lists them). `/zc:bordermodules <module> on|off` also works. The choice is saved in the world and needs no restart. Its permission tags show up in the Essentials `/zc:perms` menu and its menu in `/zc:modules` (when Essentials is installed). **With Essentials installed, `/zc:bordermodules` is switched off** (it answers with a pointer): use `/zc:modules Border` for the menu and `/zc:modules Border <module> on|off` instead.

| Module | Default | What it does |
| --- | --- | --- |
| Particle wall (`wall`) | on | Blue flame particle wall within 12 blocks of an edge |
| No building beyond the border (`build`) | on | Blocks placing and breaking blocks beyond the border, including buckets, flint and steel and bone meal (the use is cancelled, so nothing is lost). Also holds for the extra blocks of Vein Miner, Tree Capitator and hammers (Harvest 1.14.3 or newer) |
| No ender pearls beyond the border (`pearls`) | on | Ender pearls that land beyond the border are removed (not those of players with the bypass tag) |
| No ender pearls through barriers (`barrier_pearls`) | on | Ender pearls cannot pass through barrier blocks (the pearl is removed and given back; if it landed first, the thrower is sent back) |
| Shrinking border event (`shrink`, category Events) | on | `/zc:bordershrink start <end radius> <minutes>` closes the border of your dimension in from its radius to the end radius over the time given, one step a second. Everyone in that dimension gets a title at the start and end, chat warnings at 10, 5, 2 and 1 minutes and the last 30 seconds, and an action bar line within 40 blocks of the edge (distance, speed, time left). Players caught outside are pushed in as always. Saved, so it carries on after a restart; turning the module off pauses it |

Default border, all centred on 0,0: Overworld and End 10,000 blocks in every direction (x and z from -10,000 to 10,000), Nether 1,250 blocks (the same area, since 1 Nether block is 8 Overworld blocks). A world still on an earlier default (Overworld only at 35,000 from before 1.1.4, or 10,000 in every dimension from 1.1.4) is switched to this on first load; a border set with `/zc:border` is kept.

## Commands
| Command | Who | Use |
| --- | --- | --- |
| `/zc:border set <radius>` | operators | Set the radius (min 16) for the dimension you are in |
| `/zc:border center [x z]` | operators | Move the centre (default: where you stand) |
| `/zc:border off` | operators | Remove the border of your dimension |
| `/zc:border status` | operators | Show centre, radius and limits |
| `/zc:bordershrink start <end radius> <minutes>` | operators | Start a shrinking border event in your dimension (module `shrink`) |
| `/zc:bordershrink stop` / `status` | operators | Stop it where it is / show radius and time left |
| `/zc:bordermodules [module] [on\|off]` | operators | Open the modules menu (categories, then switches), or turn one module on or off (off while Essentials is installed: use `/zc:modules Border`) |

## Tags
| Tag | Effect |
| --- | --- |
| `zc:border_bypass` | Ignores the border (also in the AdminTools permission bitmask `zc:p.<hex>`, bit 8) |

Spectators are exempt from the `build` and `pearls` rules, but are still teleported back inside.

## Staff log
Staff actions (`/zc:border set`, `center` and `off`, and module switches) are sent to Essentials as the `zc:audit` script event, so they show up as STAFF lines in its logs viewer and, with its `console` module on, in the server console and ContentLog file. Without Essentials the pack writes the same line to the server console itself (`[Border] STAFF <who> ...`).

## Storage
World property `wb:cfg` (borders), `wb:modules` (disabled modules).

## License

MIT, see `LICENSE`.
