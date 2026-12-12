import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createIsolatedTestDatabase } from "../../test/isolated-database";
import {
  seedSkillDefinition,
  seedSkillVersion,
} from "../../test/skill-database";

// The shipped list names real servers; the test names its own.
vi.mock("../market/thin-page-keep", () => ({
  MCP_THIN_PAGE_KEEP_IDENTIFIERS: ["io.github.thin/kept"],
}));

describe("catalog sitemap public boundary on PostgreSQL", () => {
  let isolated: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
  let data: typeof import("@sourceweft/db");
  let repository: typeof import("./repository");
  const originalUrl = process.env.DATABASE_URL;
  const prefix = (id: string) =>
    createHash("md5").update(id).digest("hex").slice(0, 1);
  beforeAll(async () => {
    isolated = await createIsolatedTestDatabase("sitemaps");
    process.env.DATABASE_URL = isolated.url;
    data = await import("@sourceweft/db");
    repository = await import("./repository");
  }, 120_000);
  afterAll(async () => {
    if (data) await data.closeDatabase();
    if (isolated) await isolated.close();
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
  });
  test("retains only publicly readable skills and only their visible current locales", async () => {
    const visible = await seedSkillDefinition(data, {
      slug: "sitemap-visible",
    });
    const version = await seedSkillVersion(data, {
      skillId: visible,
      storageType: "db_text",
      storagePointer: "fixture:visible",
      contentHash: "a".repeat(64),
      publishedAt: new Date("2026-01-01"),
    });
    const overview = {
      summary: "Summary",
      whatItDoes: "Work",
      whenToUse: "When",
      requirements: "",
      suggestedCategories: [],
    };
    await data.db.insert(data.skillVersionOverviews).values([
      {
        skillVersionId: version,
        locale: "en",
        overview,
        model: "test",
        bundleSha256: "a".repeat(64),
        generatedAt: new Date("2025-12-01"),
      },
      {
        skillVersionId: version,
        locale: "zh-CN",
        overview,
        model: "test",
        bundleSha256: "a".repeat(64),
        hidden: true,
        generatedAt: new Date("2025-12-01"),
      },
    ]);
    for (const name of [
      "restricted",
      "archived",
      "builtin",
      "draft",
      "not-current",
      "hidden",
    ]) {
      const id = await seedSkillDefinition(data, {
        slug: "sitemap-" + name,
        ...(name === "restricted" ? { visibility: "restricted" as const } : {}),
        ...(name === "archived" ? { status: "archived" as const } : {}),
        ...(name === "builtin" ? { sourceType: "builtin" as const } : {}),
      });
      await seedSkillVersion(data, {
        skillId: id,
        storageType: "db_text",
        storagePointer: "fixture:" + name,
        contentHash: "a".repeat(64),
        status: name === "draft" ? "draft" : "published",
        isCurrent: name !== "not-current",
        manifestJson: {
          slug: "sitemap-" + name,
          displayName: name,
          version: "1.0.0",
          description: "fixture",
          visibility: "public",
          categories: [],
          ...(name === "hidden" ? { listing: "hidden" as const } : {}),
        },
      });
    }
    const index = await repository.readCatalogSitemapIndex();
    expect(
      index.shards
        .filter((s) => s.kind === "skills")
        .reduce((n, s) => n + s.count, 0),
    ).toBe(1);
    const result = await repository.readCatalogSitemapShard(
      "skills",
      prefix(visible),
    );
    expect(result.items).toEqual([
      {
        key: "sitemap-visible",
        updatedAt: "2026-01-01T00:00:00.000Z",
        overviewLocales: ["en"],
      },
    ]);
    await expect(
      repository.readCatalogSitemapShard("skills", "%"),
    ).rejects.toThrow();
  });
  test("MCP includes desktop details but excludes nonpublic and unpublished servers", async () => {
    const id = randomUUID();
    await data.db.insert(data.mcpServers).values({
      id,
      identifier: "io.github.test/desktop",
      name: "Desktop",
      status: "published",
      visibility: "public",
      desktopOnly: true,
    });
    for (const status of ["draft", "unlisted", "archived"] as const)
      await data.db.insert(data.mcpServers).values({
        id: randomUUID(),
        identifier: "io.github.test/" + status,
        name: status,
        status,
        visibility: "public",
      });
    await data.db.insert(data.mcpServers).values({
      id: randomUUID(),
      identifier: "io.github.test/private",
      name: "Private",
      status: "published",
      visibility: "private",
    });
    const index = await repository.readCatalogSitemapIndex();
    expect(
      index.shards
        .filter((s) => s.kind === "mcp")
        .reduce((n, s) => n + s.count, 0),
    ).toBe(1);
    const overview = {
      summary: "Summary",
      whatItDoes: "Work",
      whenToUse: "When",
      requirements: "",
      suggestedCategories: [],
    };
    const old = randomUUID(),
      current = randomUUID(),
      draft = randomUUID();
    await data.db.insert(data.mcpServerVersions).values([
      {
        id: old,
        serverId: id,
        version: "1",
        status: "published",
        publishedAt: new Date("2024-01-01"),
      },
      {
        id: current,
        serverId: id,
        version: "2",
        status: "published",
        publishedAt: new Date("2026-01-01"),
      },
      {
        id: draft,
        serverId: id,
        version: "3",
        status: "draft",
        publishedAt: new Date("2027-01-01"),
      },
    ]);
    await data.db.insert(data.mcpServerVersionOverviews).values([
      {
        mcpServerVersionId: old,
        locale: "zh-TW",
        overview,
        model: "test",
        inputSha256: "a".repeat(64),
      },
      {
        mcpServerVersionId: current,
        locale: "en",
        overview,
        model: "test",
        inputSha256: "b".repeat(64),
      },
      {
        mcpServerVersionId: current,
        locale: "zh-CN",
        overview,
        model: "test",
        inputSha256: "b".repeat(64),
        hidden: true,
      },
      {
        mcpServerVersionId: draft,
        locale: "zh-TW",
        overview,
        model: "test",
        inputSha256: "c".repeat(64),
      },
    ]);
    const result = await repository.readCatalogSitemapShard("mcp", prefix(id));
    expect(result.items.map((i) => i.key)).toEqual(["io.github.test/desktop"]);
    expect(result.items[0]?.overviewLocales).toEqual(["en"]);
  });

  describe("lastmod follows the page's content, not sync runs", () => {
    const overview = {
      summary: "Summary",
      whatItDoes: "Work",
      whenToUse: "When",
      requirements: "",
      suggestedCategories: [],
    };

    /** A public server updated at `updatedAt` with published versions. */
    async function seedServer(
      name: string,
      updatedAt: string,
      versions: Array<{
        publishedAt: string;
        overviews?: Array<{
          generatedAt: string;
          hidden?: boolean;
          locale?: "en" | "zh-CN" | "zh-TW";
        }>;
      }>,
    ) {
      const id = randomUUID();
      const identifier = "io.github.lastmod/" + name;
      await data.db.insert(data.mcpServers).values({
        id,
        identifier,
        name,
        status: "published",
        visibility: "public",
        updatedAt: new Date(updatedAt),
      });
      const versionIds: string[] = [];
      for (const [index, version] of versions.entries()) {
        const versionId = randomUUID();
        versionIds.push(versionId);
        await data.db.insert(data.mcpServerVersions).values({
          id: versionId,
          serverId: id,
          version: String(index + 1),
          status: "published",
          publishedAt: new Date(version.publishedAt),
        });
        for (const row of version.overviews ?? [])
          await data.db.insert(data.mcpServerVersionOverviews).values({
            mcpServerVersionId: versionId,
            locale: row.locale ?? "en",
            overview,
            model: "test",
            inputSha256: "d".repeat(64),
            hidden: row.hidden ?? false,
            generatedAt: new Date(row.generatedAt),
          });
      }
      return { id, identifier, versionIds };
    }

    async function lastmodOf(kind: "mcp" | "skills", id: string, key: string) {
      const shard = await repository.readCatalogSitemapShard(kind, prefix(id));
      return shard.items.find((item) => item.key === key)?.updatedAt;
    }

    test("an overview generated after the last edit moves lastmod to it", async () => {
      const server = await seedServer("overview-later", "2026-03-01", [
        {
          publishedAt: "2026-02-01",
          overviews: [
            { generatedAt: "2026-04-01" },
            { generatedAt: "2026-05-01", locale: "zh-CN" },
          ],
        },
      ]);
      expect(await lastmodOf("mcp", server.id, server.identifier)).toBe(
        "2026-05-01T00:00:00.000Z",
      );
    });

    test("an overview older than the last edit leaves lastmod at the edit", async () => {
      const server = await seedServer("overview-earlier", "2026-03-01", [
        {
          publishedAt: "2026-02-01",
          overviews: [{ generatedAt: "2026-02-15" }],
        },
      ]);
      expect(await lastmodOf("mcp", server.id, server.identifier)).toBe(
        "2026-03-01T00:00:00.000Z",
      );
    });

    test("only the shown version's overviews count", async () => {
      // The newer overview belongs to the version the page no longer shows.
      const server = await seedServer("overview-old-version", "2026-03-01", [
        {
          publishedAt: "2026-01-01",
          overviews: [{ generatedAt: "2026-09-01" }],
        },
        {
          publishedAt: "2026-02-01",
          overviews: [{ generatedAt: "2026-04-01" }],
        },
      ]);
      expect(await lastmodOf("mcp", server.id, server.identifier)).toBe(
        "2026-04-01T00:00:00.000Z",
      );
    });

    test("a hidden overview still counts, so hiding never moves lastmod back", async () => {
      const server = await seedServer("overview-hidden", "2026-03-01", [
        {
          publishedAt: "2026-02-01",
          overviews: [{ generatedAt: "2026-06-01", hidden: true }],
        },
      ]);
      expect(await lastmodOf("mcp", server.id, server.identifier)).toBe(
        "2026-06-01T00:00:00.000Z",
      );
    });

    test("a README recheck that changed nothing leaves lastmod alone", async () => {
      // A not_modified README fetch only restamps readme_fetched_at.
      const server = await seedServer("readme-recheck", "2026-03-01", [
        {
          publishedAt: "2026-02-01",
          overviews: [{ generatedAt: "2026-04-01" }],
        },
      ]);
      const before = await lastmodOf("mcp", server.id, server.identifier);
      await data.db
        .update(data.mcpServerVersions)
        .set({ readmeFetchedAt: new Date("2026-10-01") })
        .where(eq(data.mcpServerVersions.id, server.versionIds[0]!));
      expect(before).toBe("2026-04-01T00:00:00.000Z");
      expect(await lastmodOf("mcp", server.id, server.identifier)).toBe(before);
    });

    test("a skill's lastmod is the later of its publication and its current version's overviews", async () => {
      const seedSkill = async (
        slug: string,
        generatedAt: string,
        stale?: string,
      ) => {
        const id = await seedSkillDefinition(data, { slug });
        if (stale) {
          const old = await seedSkillVersion(data, {
            skillId: id,
            version: "0.9.0",
            isCurrent: false,
            storageType: "db_text",
            storagePointer: "fixture:" + slug + "-old",
            contentHash: "c".repeat(64),
            publishedAt: new Date("2026-01-01"),
          });
          await data.db.insert(data.skillVersionOverviews).values({
            skillVersionId: old,
            locale: "en",
            overview,
            model: "test",
            bundleSha256: "c".repeat(64),
            generatedAt: new Date(stale),
          });
        }
        const version = await seedSkillVersion(data, {
          skillId: id,
          storageType: "db_text",
          storagePointer: "fixture:" + slug,
          // Each skill its own files: skills with the same files share a page.
          contentHash: createHash("sha256").update(slug).digest("hex"),
          publishedAt: new Date("2026-03-01"),
        });
        await data.db.insert(data.skillVersionOverviews).values({
          skillVersionId: version,
          locale: "en",
          overview,
          model: "test",
          bundleSha256: "b".repeat(64),
          hidden: true,
          generatedAt: new Date(generatedAt),
        });
        return id;
      };
      const later = await seedSkill("lastmod-later", "2026-05-01");
      const earlier = await seedSkill("lastmod-earlier", "2026-02-01");
      const superseded = await seedSkill(
        "lastmod-superseded",
        "2026-02-01",
        "2026-09-01",
      );
      expect(await lastmodOf("skills", later, "lastmod-later")).toBe(
        "2026-05-01T00:00:00.000Z",
      );
      expect(await lastmodOf("skills", earlier, "lastmod-earlier")).toBe(
        "2026-03-01T00:00:00.000Z",
      );
      expect(await lastmodOf("skills", superseded, "lastmod-superseded")).toBe(
        "2026-03-01T00:00:00.000Z",
      );
    });
  });
  describe("pages that stay out of search", () => {
    /** Every key the sitemap lists for `kind`, across all shards. */
    async function listedKeys(kind: "mcp" | "skills") {
      const index = await repository.readCatalogSitemapIndex();
      const shards = await Promise.all(
        index.shards
          .filter((shard) => shard.kind === kind)
          .map((shard) =>
            repository.readCatalogSitemapShard(kind, shard.prefix),
          ),
      );
      return shards.flatMap((shard) => shard.items.map((item) => item.key));
    }

    test("skills with the same files share the page of the most-starred, shortest-slug one", async () => {
      const files = createHash("sha256").update("shared files").digest("hex");
      const seed = async (
        slug: string,
        repoStars: number,
        visibility: "public" | "restricted" = "public",
      ) => {
        const id = await seedSkillDefinition(data, {
          slug,
          repoStars,
          visibility,
        });
        await seedSkillVersion(data, {
          skillId: id,
          storageType: "db_text",
          storagePointer: "fixture:" + slug,
          contentHash: files,
          publishedAt: new Date("2026-01-01"),
        });
      };
      await seed("dup-stripe", 5);
      await seed("dup-stripe-providers-grok-plugin-skills-0123456789abcdef", 5);
      await seed("dup-fork", 1);
      // Not public, so not a page another can defer to, however starred.
      await seed("dup-restricted", 100, "restricted");
      const reads = await import("../skills/market/read-repository");

      const keys = await listedKeys("skills");
      expect(keys).toContain("dup-stripe");
      expect(keys).not.toContain(
        "dup-stripe-providers-grok-plugin-skills-0123456789abcdef",
      );
      expect(keys).not.toContain("dup-fork");
      expect((await reads.findMarketSkill("dup-stripe"))?.canonicalSlug).toBe(
        null,
      );
      expect(
        (
          await reads.findMarketSkill(
            "dup-stripe-providers-grok-plugin-skills-0123456789abcdef",
          )
        )?.canonicalSlug,
      ).toBe("dup-stripe");
      expect((await reads.findMarketSkill("dup-fork"))?.canonicalSlug).toBe(
        "dup-stripe",
      );
    });

    test("servers whose shown README is one file at least ten public servers show are noindex and unlisted", async () => {
      const shared = createHash("sha256").update("batch readme").digest("hex");
      const nearlyShared = createHash("sha256")
        .update("monorepo readme")
        .digest("hex");
      /** A server whose newest published version has README `sha`. */
      const seed = async (
        name: string,
        sha: string,
        options: { visibility?: "public" | "private"; olderSha?: string } = {},
      ) => {
        const id = randomUUID();
        const identifier = "io.github.readme/" + name;
        await data.db.insert(data.mcpServers).values({
          id,
          identifier,
          name,
          status: "published",
          visibility: options.visibility ?? "public",
        });
        const readme = (readmeSha256: string) => ({
          readmeStatus: "ok" as const,
          readmeMd: "# README",
          readmePath: "README.md",
          readmeSha256,
        });
        if (options.olderSha)
          await data.db.insert(data.mcpServerVersions).values({
            id: randomUUID(),
            serverId: id,
            version: "0",
            status: "published",
            publishedAt: new Date("2025-01-01"),
            ...readme(options.olderSha),
          });
        await data.db.insert(data.mcpServerVersions).values({
          id: randomUUID(),
          serverId: id,
          version: "1",
          status: "published",
          publishedAt: new Date("2026-01-01"),
          ...readme(sha),
        });
        return identifier;
      };
      const batch: string[] = [];
      for (let i = 0; i < 10; i += 1)
        batch.push(await seed("batch-" + i, shared));
      const monorepo: string[] = [];
      for (let i = 0; i < 9; i += 1)
        monorepo.push(await seed("monorepo-" + i, nearlyShared));
      // Neither counts towards the monorepo's README: one is not public, the
      // other shows a README of its own now.
      await seed("private", nearlyShared, { visibility: "private" });
      const moved = await seed("moved-on", "e".repeat(64), {
        olderSha: nearlyShared,
      });
      const reads = await import("../market/read-repository");

      const keys = await listedKeys("mcp");
      for (const identifier of batch) {
        expect(keys).not.toContain(identifier);
        expect((await reads.findMcp(identifier))?.searchIndexable).toBe(false);
      }
      for (const identifier of [...monorepo, moved]) {
        expect(keys).toContain(identifier);
        expect((await reads.findMcp(identifier))?.searchIndexable).toBe(true);
      }

      // The related-servers read asks for pages that stay in search only.
      const identifiersOf = async (indexableOnly: boolean) =>
        (
          await reads.listMcp({
            includeDesktopOnly: true,
            indexableOnly,
            limit: 100,
          })
        ).items.map((item) => item.identifier);
      const all = await identifiersOf(false);
      const indexable = await identifiersOf(true);
      for (const identifier of batch) {
        expect(all).toContain(identifier);
        expect(indexable).not.toContain(identifier);
      }
      for (const identifier of [...monorepo, moved]) {
        expect(indexable).toContain(identifier);
      }
    });
    test("servers with no README and no tool list from any source are noindex, unlisted and not queued for an overview", async () => {
      const tool = { name: "search", inputSchema: { type: "object" } };
      /** A public server whose newest published version is `version`. */
      const seed = async (
        name: string,
        version: {
          readmeStatus?: "pending" | "ok" | "not_found" | "error";
          readmeMd?: string;
          manifestJson?: Record<string, unknown>;
        } = {},
        server: {
          metadataJson?: Record<string, unknown>;
          older?: { readmeMd: string };
        } = {},
      ) => {
        const id = randomUUID();
        const identifier = "io.github.thin/" + name;
        await data.db.insert(data.mcpServers).values({
          id,
          identifier,
          name,
          status: "published",
          visibility: "public",
          ...(server.metadataJson ? { metadataJson: server.metadataJson } : {}),
        });
        if (server.older)
          await data.db.insert(data.mcpServerVersions).values({
            id: randomUUID(),
            serverId: id,
            version: "0",
            status: "published",
            publishedAt: new Date("2025-01-01"),
            readmeStatus: "ok",
            readmeMd: server.older.readmeMd,
          });
        const versionId = randomUUID();
        await data.db.insert(data.mcpServerVersions).values({
          id: versionId,
          serverId: id,
          version: "1",
          status: "published",
          publishedAt: new Date("2026-01-01"),
          readmeStatus: version.readmeStatus ?? "not_found",
          ...(version.readmeMd !== undefined
            ? { readmeMd: version.readmeMd }
            : {}),
          ...(version.manifestJson
            ? { manifestJson: version.manifestJson }
            : {}),
        });
        return { id, identifier, versionId };
      };
      const revision = (
        itemId: string,
        revisionNumber: number,
        values: { toolsCount: number; withdrawn?: boolean },
      ) =>
        data.db.insert(data.marketMcpToolRevisions).values({
          id: randomUUID(),
          itemId,
          source: "platform-indexed",
          revision: revisionNumber,
          toolsHash: "f".repeat(64),
          canonicalVersion: 1,
          withdrawn: values.withdrawn ?? false,
          toolsCount: values.toolsCount,
          toolsJson: values.toolsCount > 0 ? [tool] : [],
          diffJson: {},
          observedAt: new Date("2026-01-02"),
          lastConfirmedAt: new Date("2026-01-02"),
        });

      const thin = [
        await seed("nothing"),
        await seed("fetch-failed", { readmeStatus: "error" }),
        await seed("empty-readme", { readmeStatus: "ok", readmeMd: "" }),
        await seed("empty-lists", {
          manifestJson: { tools: [], toolsCount: 0 },
        }),
        // The page shows the newest version, which has no README.
        await seed("readme-gone", {}, { older: { readmeMd: "# Before" } }),
      ];
      const withdrawn = await seed("list-withdrawn");
      await revision(withdrawn.id, 1, { toolsCount: 2 });
      await revision(withdrawn.id, 2, { toolsCount: 0, withdrawn: true });
      thin.push(withdrawn);

      const kept = [
        await seed("readme", { readmeStatus: "ok", readmeMd: "# README" }),
        await seed("readme-pending", { readmeStatus: "pending" }),
        await seed("manifest-tools", { manifestJson: { tools: [tool] } }),
        await seed("manifest-count", { manifestJson: { toolsCount: 3 } }),
        await seed("metadata-count", {}, { metadataJson: { toolsCount: 1 } }),
        // On `MCP_THIN_PAGE_KEEP_IDENTIFIERS` (mocked above).
        await seed("kept"),
      ];
      const ownerListed = await seed("owner-tools");
      await data.db.insert(data.marketMcpOwnerOverrides).values({
        serverId: ownerListed.id,
        updatedBy: "owner",
        toolsJson: [tool],
      });
      const platformListed = await seed("platform-tools");
      await revision(platformListed.id, 1, { toolsCount: 1 });
      kept.push(ownerListed, platformListed);

      const reads = await import("../market/read-repository");
      const overviews = await import("../market/overview/repository");
      const keys = await listedKeys("mcp");
      const indexable = (
        await reads.listMcp({
          includeDesktopOnly: true,
          indexableOnly: true,
          limit: 100,
        })
      ).items.map((item) => item.identifier);
      const serverIds = [...thin, ...kept].map((entry) => entry.id);
      const queued = (
        await overviews.findNewMcpOverviewCandidates({ limit: 100, serverIds })
      ).map((candidate) => candidate.serverId);

      for (const entry of thin) {
        expect(keys, entry.identifier).not.toContain(entry.identifier);
        expect(indexable, entry.identifier).not.toContain(entry.identifier);
        expect(queued, entry.identifier).not.toContain(entry.id);
        expect(
          (await reads.findMcp(entry.identifier))?.searchIndexable,
          entry.identifier,
        ).toBe(false);
      }
      for (const entry of kept) {
        expect(keys, entry.identifier).toContain(entry.identifier);
        expect(indexable, entry.identifier).toContain(entry.identifier);
        expect(
          (await reads.findMcp(entry.identifier))?.searchIndexable,
          entry.identifier,
        ).toBe(true);
        // A README still being fetched is not settled, so not queued yet.
        if (entry.identifier !== "io.github.thin/readme-pending")
          expect(queued, entry.identifier).toContain(entry.id);
      }

      // A thin server some workspace installed still gets its overview.
      const workspaceId = randomUUID();
      const teamId = randomUUID();
      await data.db.insert(data.workspaces).values({
        id: workspaceId,
        organizationId: teamId,
        name: "Thin page install",
        slug: "thin-page-install-" + workspaceId,
      });
      await data.db.insert(data.workspaceMcpInstalls).values({
        id: randomUUID(),
        teamId,
        workspaceId,
        marketIdentifier: thin[0]!.identifier,
        name: "installed",
        transport: "stdio",
      });
      const queuedAfterInstall = (
        await overviews.findNewMcpOverviewCandidates({ limit: 100, serverIds })
      ).map((candidate) => candidate.serverId);
      expect(queuedAfterInstall).toContain(thin[0]!.id);
      expect(queuedAfterInstall).not.toContain(thin[1]!.id);
      expect((await reads.findMcp(thin[0]!.identifier))?.searchIndexable).toBe(
        false,
      );
    });
  });
});
