import { NextResponse } from "next/server";
import { userHasAccess } from "@/lib/access/server";
import { assertQualityProjectAccess, requireQualityUser } from "@/lib/quality/server";
import { buildTowerExtraData, mergeUnchangedTowerStructure, parseTowerWeightTonnes, towerMetadataDraft, type TowerMetadataDraft } from "@/lib/towers/metadata";

type RouteContext = { params: Promise<{ towerId: string }> };

function clean(value: unknown) { return typeof value === "string" ? value.trim() : ""; }

export async function PUT(request: Request, context: RouteContext) {
  try {
    const [{ towerId }, { service, user, role }, body] = await Promise.all([
      context.params,
      requireQualityUser(request),
      request.json() as Promise<Record<string, unknown>>,
    ]);
    const projectId = clean(body.projectId);
    if (!projectId || !towerId) return NextResponse.json({ error: "Project and tower are required." }, { status: 400 });

    const [allowed] = await Promise.all([
      userHasAccess(service, user.id, "projects.progress"),
      assertQualityProjectAccess({ service, userId: user.id, role, projectId }),
    ]);
    if (!allowed) return NextResponse.json({ error: "You do not have permission to edit tower details." }, { status: 403 });

    const { data: tower, error: towerError } = await service.from("towers")
      .select("id,project_id,name,line,extra_data,updated_at")
      .eq("id", towerId).eq("project_id", projectId).single();
    if (towerError || !tower) return NextResponse.json({ error: "Tower was not found in this project." }, { status: 404 });

    const draft = body.draft as Partial<TowerMetadataDraft> | undefined;
    const name = clean(draft?.name);
    if (!name) return NextResponse.json({ error: "Tower identifier is required." }, { status: 400 });
    const rawWeight = draft?.weightTonnes;
    const weightTonnes = parseTowerWeightTonnes(rawWeight);
    const submittedDraft: TowerMetadataDraft = {
      name, line: clean(draft?.line), towerType: clean(draft?.towerType),
      legA: clean(draft?.legA), legB: clean(draft?.legB), legC: clean(draft?.legC), legD: clean(draft?.legD),
      bodyExtension: clean(draft?.bodyExtension), height: clean(draft?.height),
      weightTonnes: weightTonnes == null ? "" : String(weightTonnes),
    };
    const currentDraft = towerMetadataDraft(tower.name ?? null, tower.line ?? null, tower.extra_data as Record<string, unknown> | null);
    const completeDraft = mergeUnchangedTowerStructure(submittedDraft, currentDraft, body.structuralFieldsEdited);
    const extraData = buildTowerExtraData(tower.extra_data as Record<string, unknown> | null, completeDraft, weightTonnes);
    const result = await service.rpc("v1_update_tower_metadata", {
      p_tower_id: towerId,
      p_project_id: projectId,
      p_actor_id: user.id,
      p_expected_updated_at: tower.updated_at,
      p_name: name,
      p_line: completeDraft.line || null,
      p_weight_t: weightTonnes,
      p_extra_data: extraData,
      p_change_reason: clean(body.reason) || null,
    });
    if (result.error) {
      const message = result.error.message || "Tower details could not be saved.";
      if (message.includes("TOWER_CONFIGURATION_LOCKED")) return NextResponse.json({ error: "Tower type, legs and height are locked because operational records are associated with this tower. Body Extension applicability can be corrected with an audit reason." }, { status: 409 });
      if (message.includes("TOWER_CONFIGURATION_REASON_REQUIRED")) return NextResponse.json({ error: "Enter a reason to correct Body Extension configuration on a tower with operational records." }, { status: 400 });
      if (message.includes("TOWER_CHANGED")) return NextResponse.json({ error: "Tower details changed elsewhere. Reload and try again." }, { status: 409 });
      if (message.includes("TOWER_IDENTIFIER_EXISTS")) return NextResponse.json({ error: "A tower with this identifier already exists in the project." }, { status: 409 });
      return NextResponse.json({ error: "Tower details could not be saved. Check the values and retry." }, { status: 400 });
    }
    return NextResponse.json({ tower: (result.data as { tower: unknown }).tower });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Tower details could not be saved.";
    if (message === "FORBIDDEN" || message.includes("permission")) return NextResponse.json({ error: "You do not have permission to edit this tower." }, { status: 403 });
    console.error("V1 tower metadata update failed", error);
    return NextResponse.json({ error: message }, { status: message.includes("non-negative") ? 400 : 500 });
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  return PUT(request, context);
}
