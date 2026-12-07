/// <reference path="../pb_data/types.d.ts" />

// Shared builds. Anyone can create one and get a share link (/?b=<id>);
// records are immutable (no update/delete rule) so links never change.
migrate(
  (app) => {
    const builds = new Collection({
      type: "base",
      name: "builds",
      listRule: "",
      viewRule: "",
      createRule: "",
      updateRule: null,
      deleteRule: null,
      fields: [
        { type: "text", name: "name", required: true, max: 120 },
        { type: "number", name: "hero_id", required: true, onlyInt: true },
        // { items: number[], abilityOrder?: number[], souls: number }
        { type: "json", name: "build", required: true, maxSize: 20000 },
        // deadlock in-game build id when imported from the community
        { type: "number", name: "source_build_id", onlyInt: true },
        { type: "autodate", name: "created", onCreate: true, onUpdate: false },
      ],
      indexes: ["CREATE INDEX idx_builds_hero ON builds (hero_id)"],
    });
    app.save(builds);
  },
  (app) => {
    app.delete(app.findCollectionByNameOrId("builds"));
  },
);
