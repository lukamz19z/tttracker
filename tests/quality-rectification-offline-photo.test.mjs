import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const source = async path => readFile(new URL(path, root), "utf8");

test("Rectification photo resolution requires persistent local storage before offline success", async () => {
  const api = await source("mobile/lib/api/quality.ts");
  const resolver = api.slice(api.indexOf("export async function resolveQualityEvidenceUri"), api.indexOf("export async function cachedQualityImageVariant"));
  assert.match(resolver, /persistentPhotoUri\(candidate\)/);
  assert.match(resolver, /if\(!online \|\| manuallyOffline\(\)\)return null/);
  assert.match(resolver, /downloadQualityFile\(file\.id,file\.file_name,variant!=="full",true\)/);
  assert.match(api, /quality:offline-photo:\$\{projectId\}:\$\{fileId\}/);
  assert.match(api, /local_uri:uri/);
});

test("revision offline packs persist all linked evidence photos and require Documents storage", async () => {
  const packs = await source("mobile/lib/offline/quality-offline-packs.ts");
  assert.match(packs, /\["before_photo","after_photo","defect_photo"\]/);
  assert.match(packs, /mime_type\?\.toLowerCase\(\)\.startsWith\("image\/"\)/);
  assert.match(packs, /uri\.startsWith\(getOfflineDirectoryUri\(\)\)/);
  assert.match(packs, /persistQualityPhotoLocalUri\(input\.projectId,file,uri\)/);
  assert.match(packs, /pack\.status=pack\.cachedPreviews===pack\.previews\?"ready":"partial"/);
});

test("Rectification detail and photo viewer resolve local evidence without offline API requests", async () => {
  const screen = await source("mobile/app/revisions/[revisionId]/[itemId].tsx");
  const gallery = await source("mobile/components/quality/QualityEvidenceGallery.tsx");
  const revision = await source("mobile/app/revisions/[revisionId].tsx");
  assert.match(screen, /<QualityEvidenceGallery files=\{files\}/);
  assert.match(gallery, /resolveQualityEvidenceUri\(photo\.file\.project_id, photo\.file, "preview", online\)/);
  assert.match(gallery, /resolveQualityEvidenceUri\(photo\.file\.project_id, photo\.file, "full", online\)/);
  assert.match(gallery, /Photo not available offline\. Connect to the internet and sync this item\./);
  assert.doesNotMatch(gallery, /downloadQualityImageVariant\(/);
  assert.doesNotMatch(gallery, /downloadQualityFile\(/);
  assert.match(revision, /prepareQualityOfflinePack\(\{projectId,revisionId:canonicalRevisionId,detail:latest/);
  assert.doesNotMatch(revision, /source_type==="punchlist"\)void prepareQualityOfflinePack/);
});
