export type Undo = (() => unknown)[];

export async function undoAll(undo: Undo): Promise<void> {
  for (const step of undo.reverse()) {
    try {
      await step();
    } catch (error) {
      console.error(`herdr import: undo failed: ${(error as Error).message}`);
    }
  }
}
