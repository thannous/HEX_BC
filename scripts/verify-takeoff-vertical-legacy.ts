/** Run through the local campaign lock, with a clean, dependency-installed checkout of the old application as argv[2]. */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { acceptOnPlan, readOwnedVersions, seedItemSendAffaire } from "../e2e/army/takeoff/poste-send-support";
import { querySql } from "../e2e/army/local/calculation-gate-support";
import { runLocalSupabaseCi, assertLoopbackSupabaseUrl } from "../src/test/local-supabase-ci";
import { createLocalCiEnvironment } from "../src/test/supabase-cli";
import { assertLocalAppPortAvailable, reserveAppPort } from "./tester-army/app-port";

const reference = "507d3afd6";
async function main() {
  assert(process.argv[2], "Pass the path of the old, clean checkout");
  const legacy = path.resolve(process.argv[2]);
  const git = (...args:string[]) => execFileSync("git",["-C",legacy,...args],{encoding:"utf8"}).trim();
  assert.equal(git("rev-parse","HEAD"), git("rev-parse",reference+"^{commit}"));
  assert.equal(git("status","--porcelain","--untracked-files=normal"),"");
  const processEnvironment = createLocalCiEnvironment(process.env);
  await runLocalSupabaseCi({
    delegatedDatabaseChecks:"the separate complete pgTAP and RLS campaign",
    async runApplication(env) {
      Object.assign(process.env,env);
      assertLoopbackSupabaseUrl(env.NEXT_PUBLIC_SUPABASE_URL!);
      const backend = new URL(env.NEXT_PUBLIC_SUPABASE_URL!);
      process.env.E2E_ALLOWED_SUPABASE_HOST = backend.hostname;
      const cookies = new Map<string,string>();
      const auth = createServerClient(backend.origin,env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,{ cookies:{
        getAll:()=>Array.from(cookies,([name,value])=>({name,value})),
        setAll:values=>values.forEach(c=>cookies.set(c.name,c.value)),
      }});
      const email = `army-vertical-legacy-${randomUUID()}@example.test`;
      const signup = await auth.auth.signUp({email,password:randomUUID()+"aB9!"});
      assert(!signup.error && signup.data.session,"local session for fictional owner");
      const userId = signup.data.user!.id;
      const tenant = await auth.from("tenant_memberships").select("tenant_id").match({user_id:userId,is_default:true}).single();
      assert(!tenant.error);
      const tenantId:string = tenant.data.tenant_id;
      const owner = {userId,tenantId,email,uiMode:"simplified" as const};
      const labels = ["Poste A", "Colonne EU", "Poste B"];
      const seed = await seedItemSendAffaire(owner,{name:"Compatibilité des envois fictifs",labels,unit:"m",
        qualifiers:{"Colonne EU":{network:"EU",material:"PVC",diameter:"Ø100"}},plans:labels.map((label,index)=>({
          name:`plan-${index+1}.pdf`,measures:{[label]:{quantity:6+index,page:1}},
        }))});
      const project = seed.projectId;
      for (const [index,plan] of seed.plans.entries()) await acceptOnPlan(owner,project,plan,[seed.items[labels[index]]]);
      const port = Number(process.argv[3] ?? 41361);
      await assertLocalAppPortAvailable(port);
      const lease = reserveAppPort({port,label:"compatibilité lot 2d"});
      const origin = `http://127.0.0.1:${port}`;
      const child = spawn(process.execPath,["node_modules/next/dist/bin/next","dev","--webpack","--hostname","127.0.0.1","--port",String(port)],{
        cwd:legacy,stdio:["ignore","ignore","ignore"],env:{
          ...processEnvironment,NEXT_TELEMETRY_DISABLED:"1",NEXT_PUBLIC_SUPABASE_URL:backend.origin,
          NEXT_PUBLIC_SUPABASE_ANON_KEY:env.NEXT_PUBLIC_SUPABASE_ANON_KEY,SUPABASE_SERVICE_ROLE_KEY:env.SUPABASE_SERVICE_ROLE_KEY,
          TAKEOFF_MODULE_ENABLED_BY_DEFAULT:"1",E2E_TELEMETRY_DISABLED:"1",
        },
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
        const create = await post("/api/estimates",{project_id:project,version:{title:"Devis fictif",date_devis:"2026-12-09",
          expected_calc_engine_version:3,currency:"EUR",margin_mode:"fixed",margin_multiplier:1,margin_bp:0,discount_bp:0,
          discount_mode:"simple",global_coefficient:1,tax_rate_bp:2000,rounding_mode:"none",rounding_step_cents:1,max_section_depth:3}});
        assert.equal(create.status,201,create.code);
        const [version] = await readOwnedVersions(project);
        await querySql(`insert into public.draft_locks(version_id,user_id,tenant_id,expires_at,session_id)
          values('${version.id}','${userId}','${tenantId}',now()+interval '15 minutes','${randomUUID()}')`);
        const destination={kind:"existing_draft",version_id:version.id};
        async function oldSend(index:number,affected=false) {
          const base=`/api/takeoff/jobs/${seed.plans[index].jobId}/item-send/`;
          const preview = await post(base+"preview",{destination,breakdown:"together"});
          assert.equal(preview.status,200,preview.code);
          assert.equal(preview.data.contract_version,undefined);
          assert.equal(preview.data.confirmable,true,JSON.stringify(preview.data.blocked));
          const sent=await post(base+"confirm",{destination,breakdown:"together",request_id:randomUUID(),plan_digest:preview.data.plan_digest});
          assert.equal(sent.status,affected ? 409 : 200,sent.code);
          if (!affected) assert.equal(sent.data.lines_written,1);
          console.log(`old app ${reference}, ${labels[index]}, preview ${preview.status}, confirmation ${sent.status}`);
        }
        // Old contract can write to the migrated database when the vertical journal is empty.
        await oldSend(0);
        const item=seed.items[labels[1]];
        const service=createClient(backend.origin,env.SUPABASE_SERVICE_ROLE_KEY!,{auth:{persistSession:false,autoRefreshToken:false}});
        await querySql(`insert into public.takeoff_level_stacks(tenant_id,project_id,revision,created_by,updated_by)
          values('${tenantId}','${project}',1,'${userId}','${userId}');
          insert into public.takeoff_vertical_registers(tenant_id,project_id,revision,created_by,updated_by)
          values('${tenantId}','${project}',1,'${userId}','${userId}');`);
        const part=await service.rpc("set_takeoff_item_vertical_part",{p_tenant_id:tenantId,p_project_id:project,p_actor:userId,p_command:{
          intent_key:randomUUID(),gesture:"set",expected_revision:0,item_id:item,part:{measure:"length",unit:"m",quantity:25.3,
            verticals_count:1,left_out_count:0,register_revision:1,stack_revision:1,list_revision:1,scope_kind:"all",
            shaft_id:null,shaft_number:null,shaft_label:null,lines:[{nature:"EU",material:"PVC",material_key:"pvc",diameter:"Ø100",diameter_key:"ø:100"}]},
        }});
        assert.equal(part.error?.code,undefined);
        const args={p_tenant:tenantId,p_project:project,p_actor:userId,p_version:version.id,p_module:true,
          p_choices:[{item_id:item,action:"set"}]};
        const planned=await service.rpc("preview_takeoff_vertical_send",args);
        assert.equal(planned.error?.code,undefined);
        const sent=await service.rpc("confirm_takeoff_vertical_send",{...args,p_digest:planned.data.digest,p_request:randomUUID(),
          p_amounts:{before:0,after:0,lines:{[item]:[0,0]}}});
        assert.equal(sent.error?.code,undefined);
        await oldSend(1,true);
        await oldSend(2);
        const journal=await service.from("takeoff_item_vertical_send_parts").select("quantity,takeoff_item_send_targets(estimate_items(quantity))")
          .match({version_id:version.id,state:"live"}).single();
        assert.deepEqual(journal.data,{quantity:25.3,takeoff_item_send_targets:{estimate_items:{quantity:26}}});
      } finally {
        child.kill("SIGTERM");
        await closed;
        lease.release();
      }
    },
  });
}
main().catch(error=>{console.error(error instanceof Error ? error.message : "Legacy validation failed");process.exitCode=1;});
