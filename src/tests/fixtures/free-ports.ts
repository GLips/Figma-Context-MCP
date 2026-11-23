import { createServer, type Server } from "node:net";

/**
 * `count` distinct loopback ports the OS just handed out, released before this returns so a test
 * can bind them itself. Tests never use fixed ports: several worktrees run the suite at once, and a
 * literal port collides. All are held together while reserving, so no two of them are the same.
 * Only for code that must be told a port up front (a WS block, a restart on the same port, a
 * spawned server); anything that can bind port 0 and read back its address should do that instead.
 */
export async function reserveFreeLoopbackPorts(count: number): Promise<number[]> {
  const holds: Server[] = [];
  try {
    for (let i = 0; i < count; i++) {
      const hold = createServer();
      holds.push(hold);
      await new Promise<void>((resolve, reject) => {
        hold.once("error", reject);
        hold.listen(0, "127.0.0.1", resolve);
      });
    }
    return holds.map((hold) => {
      const address = hold.address();
      if (!address || typeof address === "string") throw new Error("Expected a TCP address");
      return address.port;
    });
  } finally {
    await Promise.all(
      holds.map((hold) => new Promise<void>((resolve) => hold.close(() => resolve()))),
    );
  }
}

/** One free loopback port; see `reserveFreeLoopbackPorts`. */
export async function reserveFreeLoopbackPort(): Promise<number> {
  const [port] = await reserveFreeLoopbackPorts(1);
  return port;
}
