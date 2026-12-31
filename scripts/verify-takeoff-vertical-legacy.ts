/** Under the local campaign lock: <clean checkout> [port] [expected main commit, default 507d3afd6]. */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { acceptOnPlan, readOwnedVersions, seedItemSendAffaire } from "../e2e/army/takeoff/poste-send-support";
import { querySql } from "../e2e/army/local/calculation-gate-support";
import { runLocalSupabaseCi } from "../src/test/local-supabase-ci";
import { assertLoopbackSupabaseUrl } from "../src/test/local-supabase-status";
import { createLocalCiEnvironment } from "../src/test/supabase-cli";
import { assertLocalAppPortAvailable, reserveAppPort } from "./tester-army/app-port";

// Only the named step and HTTP/SQL codes are printed. Session, environment and response bodies stay private.
let step = "verify old checkout";
const reference = process.argv[4] ?? "507d3afd6";
async function main() {
  assert(process.argv[2], "Pass the path of the old, clean checkout");
  const legacy = path.resolve(process.argv[2]);
  const git = (...args:string[]) => execFileSync("git",["-C",legacy,...args],{encoding:"utf8"}).trim();
  assert.match(reference,/^[0-9a-f]{7,40}$/u);
  const expected = git("rev-parse",reference+"^{commit}");
  assert.equal(git("rev-parse","HEAD"), expected);
  assert.equal(git("merge-base", "507d3afd6", expected), git("rev-parse","507d3afd6^{commit}"));
  assert.equal(git("merge-base", "origin/main", expected), expected);
  assert.equal(git("status","--porcelain","--untracked-files=normal"),"");
  const previousContracts = createRequire(path.join(legacy,"package.json"))("./src/lib/takeoff/item-send-contracts.ts") as
    Pick<typeof import("../src/lib/takeoff/item-send-contracts"), "itemSendPreviewResponseSchema">;
  const processEnvironment = createLocalCiEnvironment(process.env);
  await runLocalSupabaseCi({
    delegatedDatabaseChecks:"the separate complete pgTAP and RLS campaign",
    async runApplication(env) {
      assertLoopbackSupabaseUrl(env.NEXT_PUBLIC_SUPABASE_URL!);
      const backend = new URL(env.NEXT_PUBLIC_SUPABASE_URL!);
      const fixtureEnvironment = { ...env, E2E_ALLOWED_SUPABASE_HOST: backend.hostname };
      const previous = new Map(Object.keys(fixtureEnvironment).map(key => [key, process.env[key]]));
      try {
        Object.assign(process.env, fixtureEnvironment);
        const cookies = new Map<string,string>();
        const auth = createServerClient(backend.origin,env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,{ cookies:{
          getAll:()=>Array.from(cookies,([name,value])=>({name,value})),
          setAll:values=>values.forEach(c=>cookies.set(c.name,c.value)),
        }});
        step = "sign up";
        const email = `army-vertical-legacy-${randomUUID()}@example.test`;
        const signup = await auth.auth.signUp({email,password:randomUUID()+"aB9!"});
        assert(!signup.error && signup.data.session,"local session for fictional owner");
        const userId = signup.data.user!.id;
        step = "resolve tenant";
        const tenant = await auth.from("tenant_memberships").select("tenant_id").match({user_id:userId,is_default:true}).single();
        assert(!tenant.error);
        const tenantId:string = tenant.data.tenant_id;
        const owner = {userId,tenantId,email,uiMode:"simplified" as const};
        const labels = ["Poste A", "Colonne EU", "Poste B", "Poste C"];
        step = "publish fictional readings";
        const seed = await seedItemSendAffaire(owner,{name:"Compatibilité des envois fictifs",labels,unit:"m",pages:[1],
          qualifiers:{"Colonne EU":{network:"EU",material:"PVC",diameter:"Ø100"}},plans:labels.map((label,index)=>({
            name:`plan-${index+1}.pdf`,measures:{[label]:{quantity:6+index,page:1}},
          }))});
        const project = seed.projectId;
        step = "accept fictional readings";
        for (const [index,plan] of seed.plans.entries()) await acceptOnPlan(owner,project,plan,[seed.items[labels[index]]]);
        step = "build previous app";
        const appEnvironment: NodeJS.ProcessEnv = {
          ...processEnvironment, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1",
          // The old release checks its pages and tests in the same Next.js TypeScript process.
          NODE_OPTIONS: "--max-old-space-size=12288", NATIVE_STACK_WAIT_SECONDS: "300",
          NEXT_PUBLIC_SUPABASE_URL: backend.origin, NEXT_PUBLIC_SUPABASE_ANON_KEY: env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
          SUPABASE_SERVICE_ROLE_KEY: env.SUPABASE_SERVICE_ROLE_KEY, TAKEOFF_MODULE_ENABLED_BY_DEFAULT: "1",
          E2E_TELEMETRY_DISABLED: "1",
        };
        console.log("Compile the original release", git("rev-parse", "HEAD"));
        execFileSync(process.execPath, ["--import", "tsx", "scripts/next-build.mjs", "--webpack"], {cwd: legacy, env: appEnvironment, stdio: "inherit"});
        console.log("Previous Next.js build", readFileSync(path.join(legacy, ".next/BUILD_ID"), "utf8").trim());
        const port = Number(process.argv[3] ?? 41361);
        await assertLocalAppPortAvailable(port);
        const lease = reserveAppPort({port,label:"compatibilité lot 2d"});
        const origin = `http://127.0.0.1:${port}`;
        const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], {
          cwd: legacy, stdio: ["ignore","ignore","ignore"], env: appEnvironment,
        });
        const closed = once(child,"close");
        try {
          let ready=false;
          for(let n=0;n<120;n++) {
            if (child.exitCode !== null) throw Error("Old Next.js process exited before listening");
            try { await fetch(origin+"/api/health",{signal:AbortSignal.timeout(2500)}); ready=true; break; } catch { await delay(500); }
          }
          assert(ready,"Old Next.js app is listening");
          async function post(url:string,body:unknown) {
            const response = await fetch(origin+url,{method:"POST",headers:{"content-type":"application/json",origin,
              cookie:Array.from(cookies,([key,value])=>`${key}=${value}`).join("; ")},body:JSON.stringify(body),signal:AbortSignal.timeout(90000)});
            const envelope = await response.json();
            return {status:response.status,data:envelope.data,code:envelope.error?.code};
          }
          step = "create estimate through previous app";
          const create = await post("/api/estimates",{project_id:project,version:{title:"Devis fictif",date_devis:"2026-12-09",
            expected_calc_engine_version:3,currency:"EUR",margin_mode:"fixed",margin_multiplier:1,margin_bp:0,discount_bp:0,
            discount_mode:"simple",global_coefficient:1,tax_rate_bp:2000,rounding_mode:"none",rounding_step_cents:1,max_section_depth:3}});
          assert.equal(create.status,201,create.code);
          const [version] = await readOwnedVersions(project);
          step = "acquire draft lease";
          await querySql(`insert into public.draft_locks(version_id,user_id,tenant_id,expires_at,session_id)
            values('${version.id}','${userId}','${tenantId}',now()+interval '15 minutes','${randomUUID()}')`);
          const destination={kind:"existing_draft",version_id:version.id};
          async function oldSend(index:number,affected=false) {
            step = "send plan through previous app";
            const base=`/api/takeoff/jobs/${seed.plans[index].jobId}/item-send/`;
            const choices = {destination, breakdown: "together", resolutions: [] as Array<{key:string; choice:{kind:"use_retained"}}>};
            let preview = await post(base+"preview", choices);
            if (affected && preview.status === 200 && !preview.data.confirmable) {
              for (const point of preview.data.to_resolve) {
                if (point.options.some((option:{kind:string})=>option.kind === "use_retained")) {
                  choices.resolutions.push({key:point.key,choice:{kind:"use_retained"}});
                }
              }
              if (choices.resolutions.length) preview = await post(base+"preview", choices);
            }
            assert.equal(preview.status,200,preview.code);
            previousContracts.itemSendPreviewResponseSchema.parse(preview.data);
            assert.equal(preview.data.contract_version,undefined);
            assert.equal(preview.data.confirmable,true,JSON.stringify(preview.data.blocked));
            const sent=await post(base+"confirm",{...choices,request_id:randomUUID(),plan_digest:preview.data.plan_digest});
            console.log(`old app ${reference}, ${labels[index]}, preview ${preview.status}, confirmation ${sent.status}`);
            assert.equal(sent.status,affected ? 409 : 200,sent.code);
            if (!affected) assert.equal(sent.data.lines_written,1);
          }
          // Old contract can write to the migrated database when the vertical journal is empty.
          await oldSend(0);
          const item=seed.items[labels[1]];
          const service=createClient(backend.origin,env.SUPABASE_SERVICE_ROLE_KEY!,{auth:{persistSession:false,autoRefreshToken:false}});
          await querySql(`insert into public.takeoff_level_stacks(tenant_id,project_id,revision,created_by,updated_by)
            values('${tenantId}','${project}',1,'${userId}','${userId}');
            insert into public.takeoff_vertical_registers(tenant_id,project_id,revision,created_by,updated_by)
            values('${tenantId}','${project}',1,'${userId}','${userId}');`);
          step = "save vertical source";
          const part=await service.rpc("set_takeoff_item_vertical_part",{p_tenant_id:tenantId,p_project_id:project,p_actor:userId,p_command:{
            intent_key:randomUUID(),gesture:"set",expected_revision:0,item_id:item,part:{measure:"length",unit:"m",quantity:25.3,
              verticals_count:1,left_out_count:0,register_revision:1,stack_revision:1,list_revision:1,scope_kind:"all",
              shaft_id:null,shaft_number:null,shaft_label:null,lines:[{nature:"EU",material:"PVC",material_key:"pvc",diameter:"Ø100",diameter_key:"ø:100"}]},
          }});
          assert.equal(part.error?.code,undefined);
          const args={p_tenant:tenantId,p_project:project,p_actor:userId,p_version:version.id,p_module:true,
            p_choices:[{item_id:item,action:"set"}]};
          step = "preview vertical amount";
          const planned=await service.rpc("preview_takeoff_vertical_send",args);
          assert.equal(planned.error?.code,undefined);
          step = "confirm vertical amount";
          const sent=await service.rpc("confirm_takeoff_vertical_send",{...args,p_digest:planned.data.digest,p_request:randomUUID(),
            p_amounts:{before:0,after:0,lines:{[item]:[0,0]}}});
          assert.equal(sent.error?.code,undefined);
          await oldSend(1,true);
          await oldSend(2);
          step = "verify conserved target";
          const journal=await service.from("takeoff_item_vertical_send_parts").select("quantity,takeoff_item_send_targets(estimate_items(quantity))")
            .match({version_id:version.id,state:"live"}).single();
          assert.deepEqual(journal.data,{quantity:25.3,takeoff_item_send_targets:{estimate_items:{quantity:26}}});
          step = "preserve the sent quantity as a manual entry";
          const address=await service.from("takeoff_item_send_targets").select("estimate_item_id").match({version_id:version.id,item_id:item}).single();
          assert.ok(address.data?.estimate_item_id);
          const lineId=address.data.estimate_item_id;
          await querySql(`begin; select set_config('miaouffrage.estimate_v3_writer','${version.id}',true);
            update public.estimate_items set unit_code='u' where id='${lineId}' and version_id='${version.id}'; commit;`);
          const withdrawal={...args,p_choices:[{item_id:item,action:"withdraw",keep:true}]};
          const kept=await service.rpc("preview_takeoff_vertical_send",withdrawal);
          assert.equal(kept.error?.code,undefined);
          const receipt=await service.rpc("confirm_takeoff_vertical_send",{...withdrawal,p_digest:kept.data.digest,p_request:randomUUID(),
            p_amounts:{before:0,after:0,lines:{[item]:[0,0]}}});
          assert.equal(receipt.error?.code,undefined);
          assert.equal(receipt.data.lines[0].action,"keep");
          await oldSend(1,true);
          await oldSend(3);
          const manual=await service.from("estimate_items").select("quantity,unit_code").eq("id",lineId).single();
          assert.deepEqual(manual.data,{quantity:26,unit_code:"u"});
        } finally {
          child.kill("SIGTERM");
          await closed;
          lease.release();
        }
      } finally {
        // The owning stack deliberately rejects application credentials in its stop/destroy environment.
        for (const [name, value] of previous) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      }
    },
  });
}
main().catch(error => {
  if (error instanceof AggregateError && error.errors.length > 1) console.error("Additional stack cleanup failures:", error.errors.length - 1);
  const phase = error instanceof AggregateError ? error.errors[0] : error;
  const cause = phase instanceof Error && phase.cause instanceof Error ? phase.cause : phase;
  const diagnostic = cause instanceof assert.AssertionError && /^[A-Z_0-9]+$/.test(cause.message) ? cause.message :
    cause instanceof Error && /^(?:Owned local SQL failed: |Failed to query the local |Old Next.js process |Generated proposals require )/.test(cause.message) ? cause.message :
    cause instanceof assert.AssertionError ? cause.stack?.split("\n").find(line => line.includes("verify-takeoff-vertical-legacy"))?.trim() : "";
  console.error("Previous release validation failed at", step, diagnostic ?? "");
  process.exitCode = 1;
});
