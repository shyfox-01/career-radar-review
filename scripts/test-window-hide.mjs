// A window the program showed to the person (to sign in) and then hid again keeps answering the
// program's scripts, also on a page its own scripts draw on the next frame (SmartRecruiters,
// Yello). The windows are real application windows; one "shown" here is put far off the screen,
// fully transparent, out of the taskbar and never focused, so nothing comes on the screen.
// Local fake pages only.
//   npx electron scripts/test-window-hide.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createElectronApplySessions } from "../src/desktop/apply-sessions.js";

if (process.versions.electron)
  run().catch(async (error) => {
    console.error(error.stack);
    (await import("electron")).app.exit(1);
  });

const FORM =
  '<form><label>Full name <input name="name"></label><label>Email <input name="email"></label><button type="button">Next</button></form>';
// Drawn by the page's script on its next frame, as single-page sites do.
const SPA = `<!doctype html><html><head><meta charset="utf-8"><title>Apply</title></head><body><script>requestAnimationFrame(() => { document.body.innerHTML = ${JSON.stringify(FORM)}; });</script></body></html>`;

async function run() {
  const { app, BrowserWindow, session } = await import("electron");
  setTimeout(() => {
    console.error("FAIL window hide: watchdog fired");
    app.exit(3);
  }, 4 * 60_000).unref();
  const work = await mkdtemp(path.join(tmpdir(), "career-radar-window-hide-"));
  app.setPath("userData", work);
  app.on("window-all-closed", () => {});
  // Shown, but where no one can see it: off the screen, transparent, never focused.
  const made = [];
  // Out of sight: hidden, or parked off the screen, transparent and never focused.
  const outOfSight = (w) =>
    !w.isVisible() || (w.getOpacity() === 0 && w.getPosition()[0] <= -20000 && !w.isFocusable());
  class OutOfSight extends BrowserWindow {
    constructor(options) {
      super({
        ...options,
        x: -32000,
        y: -32000,
        opacity: 0,
        skipTaskbar: true,
        focusable: false,
      });
      made.push(this);
    }
    show() {
      this.showInactive();
    }
    focus() {}
  }
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(SPA);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  await app.whenReady();
  const sessions = createElectronApplySessions({
    BrowserWindow: OutOfSight,
    session,
    allowLocal: true,
    shell: { openExternal: async () => {} },
  });
  let failed = 0;
  const timed = async (work) => {
    const started = Date.now();
    const out = await work();
    return { out, ms: Date.now() - started };
  };
  // [name, shown before hiding]
  for (const [name, shown] of [
    ["never shown, then hidden", false],
    ["shown to sign in, then hidden", true],
  ]) {
    const driver = sessions.createDriver({ id: name, entryUrl: `${origin}/job` });
    try {
      await driver.load(`${origin}/job`);
      if (shown) {
        await driver.show({ login: true });
        assert.equal(made.at(-1).isVisible(), true, "the window was shown");
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      await driver.hide();
      assert.ok(outOfSight(made.at(-1)), "out of sight after hide");
      await driver.load(`${origin}/apply`);
      const first = await timed(() => driver.read());
      assert.ok(first.out.fields.length >= 2, `the page was drawn (${first.out.fields.length})`);
      assert.ok(first.ms < 15_000, `read answered in ${first.ms} ms`);
      const again = await timed(() => driver.controls());
      assert.ok(again.ms < 15_000, `controls answered in ${again.ms} ms`);
      // Shown once more (a second sign-in) and put away again: the next page is drawn too.
      if (shown) {
        await driver.show({ login: true });
        assert.equal(made.at(-1).isVisible(), true, "shown again");
        assert.equal(made.at(-1).getOpacity(), 1, "back on the screen when shown again");
        await new Promise((resolve) => setTimeout(resolve, 500));
        await driver.hide();
        assert.ok(outOfSight(made.at(-1)), "out of sight again");
        await driver.load(`${origin}/apply?again=1`);
        const third = await driver.read();
        assert.ok(
          third.fields.length >= 2,
          `drawn after the second sign-in (${third.fields.length})`,
        );
      }
      console.log(`PASS ${name}: read in ${first.ms} ms, controls in ${again.ms} ms`);
    } catch (error) {
      failed++;
      console.log(`FAIL ${name}: ${error.message}`);
    } finally {
      await driver.close();
    }
  }
  await sessions.shutdown().catch(() => {});
  await new Promise((resolve) => server.close(resolve));
  await rm(work, { recursive: true, force: true }).catch(() => {});
  console.log(`Window hide: 2 cases, ${failed} failed.`);
  app.exit(failed ? 1 : 0);
}
