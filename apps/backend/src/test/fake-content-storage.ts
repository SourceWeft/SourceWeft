/**
 * In-memory stand-in for `modules/sources/storage` for tests that write skill
 * files through the registry. Mock factories are hoisted and cannot see a
 * file's imports, so the store stays a hoisted literal and the factory
 * reaches the fake with a dynamic import:
 *
 *   const store = vi.hoisted(() => ({ objects: new Map<string, Buffer>() }));
 *   vi.mock("../../sources/storage", async () =>
 *     (await import("../../../test/fake-content-storage")).fakeContentStorage(store),
 *   );
 *
 * The store is the test's own: inspect `objects` to assert what was written.
 */
export type ContentStorageStore = { objects: Map<string, Buffer> };

export function fakeContentStorage(store: ContentStorageStore) {
  const contentTypes = new Map<string, string>();
  return {
    // Object helpers by key, with the real ones' contracts: a missing key
    // downloads as null, a prefix must end in "/", listings are in key order.
    uploadArtifactObject: async (input: {
      key: string;
      body: Uint8Array;
      contentType: string;
    }) => {
      store.objects.set(input.key, Buffer.from(input.body));
      contentTypes.set(input.key, input.contentType);
    },
    downloadArtifactObjectWithMetadata: async (input: {
      key: string;
      maxBytes?: number;
    }) => {
      const body = store.objects.get(input.key);
      if (!body) return null;
      if (input.maxBytes !== undefined && body.byteLength > input.maxBytes) {
        throw new Error("The object is larger than the download limit");
      }
      return {
        body: new Uint8Array(body),
        contentType: contentTypes.get(input.key) ?? "application/octet-stream",
        metadata: {},
      };
    },
    deleteArtifactObject: async (input: { key: string }) => {
      store.objects.delete(input.key);
      contentTypes.delete(input.key);
    },
    deleteArtifactObjectsByPrefix: async (input: { prefix: string }) => {
      if (!input.prefix.endsWith("/")) {
        throw new Error("A canonical prefix ending in '/' is required");
      }
      for (const key of [...store.objects.keys()]) {
        if (key.startsWith(input.prefix)) store.objects.delete(key);
      }
    },
    listArtifactObjectKeysByPrefix: async (input: {
      prefix: string;
      maxKeys?: number;
    }) =>
      [...store.objects.keys()]
        .filter((key) => key.startsWith(input.prefix))
        .sort()
        .slice(0, input.maxKeys ?? 1_000),
    getContentStorageBucketName: () => "bucket",
    sandboxAssetObjectExists: async ({ key }: { key: string }) =>
      store.objects.has(key),
    uploadFileObject: async (input: { key: string; body: Buffer }) => {
      store.objects.set(input.key, input.body);
      return { bucket: "bucket", key: input.key };
    },
  };
}
