// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  exists: vi.fn(),
  stat: vi.fn(),
  open: vi.fn(),
  close: vi.fn(),
}));

vi.mock("electron", () => ({
  app: { on: vi.fn(), getAppPath: () => "/test/desktop" },
  BrowserWindow: { fromWebContents: (sender: { window: unknown }) => sender.window },
  ipcMain: {
    on: register,
    handle: register,
  },
}));

function register(name: string, handler: (...args: unknown[]) => unknown) {
  mocks.handlers.set(name, handler);
}

vi.mock("child_process", () => ({
  execFile: (_file: string, _args: string[], _options: unknown, callback: (error: null, output: string) => void) =>
    callback(null, '{"version":"test"}'),
}));
vi.mock("fs", async (original) => ({
  ...await original<typeof import("fs")>(),
  existsSync: mocks.exists,
}));
vi.mock("fs/promises", async (original) => ({
  ...await original<typeof import("fs/promises")>(),
  stat: mocks.stat,
  open: mocks.open,
  readFile: vi.fn(async () => '{"server_url":"https://example.test"}'),
}));
vi.mock("./daemon-port", () => ({
  probeProfileHealth: vi.fn(async () => null),
  readDaemonPortRecord: vi.fn(async () => null),
}));

function logWindow() {
  const webContents = {
    isDestroyed: () => false, isCrashed: () => false, isLoadingMainFrame: () => false,
    mainFrame: { isDestroyed: () => false, detached: false, send: vi.fn() },
  };
  const window = { isDestroyed: vi.fn(() => false), webContents };
  const event = { sender: Object.assign(webContents, { window }) };
  return {
    send: webContents.mainFrame.send,
    start: () => mocks.handlers.get("daemon:start-log-stream")!(event),
    stop: () => mocks.handlers.get("daemon:stop-log-stream")!(event),
  };
}

describe("desktop daemon log stream", () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.resetAllMocks();
    vi.useFakeTimers();
    mocks.handlers.clear();
    mocks.exists.mockReturnValue(true);
    mocks.stat.mockResolvedValue({ size: 0 });
    mocks.open.mockImplementation(async () => {
      if (!mocks.exists()) throw Object.assign(new Error("log missing"), { code: "ENOENT" });
      return { stat: mocks.stat, close: mocks.close };
    });
    const { setupDaemonManager } = await import("./daemon-manager");
    setupDaemonManager(() => null);
    await mocks.handlers.get("daemon:set-target-api-url")!({}, "https://example.test");
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("attaches when the log becomes available during an active subscription", async () => {
    const viewer = logWindow();
    mocks.exists.mockReturnValue(false);
    viewer.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.stat).not.toHaveBeenCalled();

    mocks.exists.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(2_000);

    expect(mocks.stat).toHaveBeenCalledOnce();
    expect(mocks.close).toHaveBeenCalledOnce();
    viewer.stop();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(mocks.stat).toHaveBeenCalledOnce();
  });

  it("cancels a pending retry when the owner stops", async () => {
    const viewer = logWindow();
    mocks.exists.mockReturnValue(false);
    viewer.start();
    await vi.advanceTimersByTimeAsync(0);

    viewer.stop();
    mocks.exists.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(2_000);

    expect(mocks.stat).not.toHaveBeenCalled();
  });

  it("does not resume polling when stopped during initial stat", async () => {
    const viewer = logWindow();
    let finishStat!: (stats: { size: number }) => void;
    mocks.stat.mockReturnValueOnce(new Promise((resolve) => { finishStat = resolve; }));
    viewer.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.stat).toHaveBeenCalled();

    viewer.stop();
    finishStat({ size: 0 });
    await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(mocks.stat).toHaveBeenCalledOnce();
    expect(mocks.close).toHaveBeenCalledOnce();
  });

  it("keeps the new owner's subscription when the old owner's retry was pending", async () => {
    const first = logWindow();
    const second = logWindow();
    mocks.exists.mockReturnValue(false);
    first.start();
    await vi.advanceTimersByTimeAsync(0);

    mocks.exists.mockReturnValue(true);
    second.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.stat).toHaveBeenCalledOnce();

    first.stop();
    await vi.advanceTimersByTimeAsync(2_000);

    // Only the second owner polls every 500 ms. The old retry must stay cancelled.
    expect(mocks.stat).toHaveBeenCalledTimes(5);
    second.stop();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(mocks.stat).toHaveBeenCalledTimes(5);
    expect(mocks.close).toHaveBeenCalledTimes(5);
  });

  it("drops bytes read after the subscription has stopped", async () => {
    const viewer = logWindow();
    let finishRead!: () => void;
    mocks.open.mockResolvedValue({
      stat: async () => ({ size: 5 }),
      read: (buffer: Buffer) => new Promise((resolve) => {
        finishRead = () => resolve({ bytesRead: buffer.write("line\n") });
      }),
      close: vi.fn(),
    });
    viewer.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(finishRead).toBeTypeOf("function");

    viewer.stop();
    finishRead();
    await vi.advanceTimersByTimeAsync(0);

    expect(viewer.send).not.toHaveBeenCalled();
  });
});
