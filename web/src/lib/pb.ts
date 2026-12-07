import PocketBase from "pocketbase";
import type { Build } from "@/data/types";

/**
 * PocketBase base URL. Production: the static build is served by PocketBase, so
 * "/" (same origin). Dev: compose sets VITE_PB_URL to the pb container.
 */
export const pbUrl = import.meta.env.VITE_PB_URL || "/";
export const pb = new PocketBase(pbUrl);
pb.autoCancellation(false);

export interface SharedBuild {
  build: Build;
  souls: number;
}

export async function saveShared(build: Build, souls: number): Promise<string> {
  const rec = await pb.collection("builds").create({
    name: build.name || "Untitled build",
    hero_id: build.heroId,
    build: { ...build, souls },
    source_build_id: build.sourceBuildId ?? null,
  });
  return rec.id;
}

export async function loadShared(id: string): Promise<SharedBuild> {
  const rec = await pb.collection("builds").getOne(id);
  const { souls, ...build } = rec.build as Build & { souls?: number };
  return { build: { ...build, name: rec.name, heroId: rec.hero_id }, souls: souls ?? 20000 };
}
