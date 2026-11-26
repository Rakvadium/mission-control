import assert from "node:assert/strict";
import { test } from "node:test";
import { matchesAny, matchesGlob } from "./glob.ts";

test("an exact path matches only itself", () => {
  assert.equal(matchesGlob("app/page.tsx", "app/page.tsx"), true);
  assert.equal(matchesGlob("app/page.tsx.bak", "app/page.tsx"), false);
  assert.equal(matchesGlob("xapp/page.tsx", "app/page.tsx"), false);
});

test("dir/** covers everything under the folder and nothing beside it", () => {
  assert.equal(matchesGlob("app/a.ts", "app/**"), true);
  assert.equal(matchesGlob("app/deep/b/c.ts", "app/**"), true);
  assert.equal(matchesGlob("application/a.ts", "app/**"), false);
  assert.equal(matchesGlob("lib/app/a.ts", "app/**"), false);
});

test("**/*.suffix matches that suffix at any depth, including the root", () => {
  assert.equal(matchesGlob("a.stories.tsx", "**/*.stories.tsx"), true);
  assert.equal(matchesGlob("components/x/role.stories.tsx", "**/*.stories.tsx"), true);
  assert.equal(matchesGlob("components/role.tsx", "**/*.stories.tsx"), false);
  assert.equal(matchesGlob("components/role.stories.tsx.orig", "**/*.stories.tsx"), false);
});

test("a single * stays within one path segment, and dots are literal", () => {
  assert.equal(matchesGlob("app/a.ts", "app/*.ts"), true);
  assert.equal(matchesGlob("app/deep/a.ts", "app/*.ts"), false);
  assert.equal(matchesGlob("app/aXts", "app/a.ts"), false);
});

test("matchesAny is true when any pattern matches", () => {
  assert.equal(matchesAny("c/x.test.ts", ["**/*.stories.tsx", "**/*.test.ts"]), true);
  assert.equal(matchesAny("c/x.ts", ["**/*.stories.tsx", "**/*.test.ts"]), false);
});
