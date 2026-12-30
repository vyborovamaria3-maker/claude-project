
"""Build source-only overlay from exact isolated runtime files. Never edit inputs.
Only run after explicit source-path review; compact checkout SHA must be observed locally."""
import argparse,hashlib,json
from pathlib import Path
BASE_RESUME="179ee551aec7f4cc38edcfba93dc324d28134dac7feedb8172486b469dd9b6a7"
BASE_AUTH="095ce727da064d163280f4487f391a97319eb1afb29e908849f54f20290c9977"
BASE_BACKEND="3a4199db84f4903ca3b3566f4b05e51761b9b87b90bed6e803cd5d06d9890701"
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def once(s,old,new):
 if s.count(old)!=1:raise RuntimeError("runtime anchor mismatch: "+old[:100])
 return s.replace(old,new,1)
def patch_checkout(s):
 assert 'from "@/lib/telegram/miniapp-http"' in s and 'const completed =' in s and 'body.initData' in s
 s=once(s,'export async function POST(req: NextRequest) {',"\nasync function syncTestCredential(initData: string, login: string) {\n  const enabled = process.env.POTAPOFF_TEST_CORE_SYNC_ENABLED === \"1\";\n  if (!enabled) return { state: \"disabled\" as const };\n  if (process.env.POTAPOFF_MINIAPP_TEST_PROFILE !== \"1\" ||\n      process.env.BACKEND_URL !== \"http://127.0.0.1:8311\") {\n    return { state: \"failed\" as const, response: miniAppJson({error:\"TEST_CORE_SYNC_PENDING\"}, {status:503}) };\n  }\n  const key = process.env.POTAPOFF_TEST_SYNC_FRONT_KEY;\n  if (!key || key.length < 32) return { state:\"failed\" as const,response:miniAppJson({error:\"TEST_CORE_SYNC_PENDING\"},{status:503}) };\n  try {\n    const r=await fetch(\"http://127.0.0.1:8311/api/v1/test-admin/core-credential-sync\",{\n      method:\"POST\",headers:{\"Content-Type\":\"application/json\",\"X-Test-Credential-Sync-Front-Key\":key},\n      body:JSON.stringify({initData,login}),cache:\"no-store\",redirect:\"error\",signal:AbortSignal.timeout(15000)\n    });\n    const data=await r.json();\n    if(r.status===404 && data?.error===\"NO_PAID_TEST_GRANT\")return {state:\"missing\" as const};\n    if(r.status===409)return {state:\"failed\" as const,response:miniAppJson({error:\"TEST_CORE_SYNC_DENIED\"},{status:409})};\n    if(!r.ok || data?.websiteReady!==true || data?.mode!==\"DEMO\" || data?.status!==\"paid\" ||\n       data?.login!==login || typeof data?.payload!==\"string\" || !/^sub:[a-f0-9]{64}$/.test(data.payload) ||\n       typeof data?.password!==\"string\" || !/^[A-Z0-9]{32}$/.test(data.password)) {\n      return {state:\"failed\" as const,response:miniAppJson({error:\"TEST_CORE_SYNC_PENDING\"},{status:503})};\n    }\n    return {state:\"ready\" as const,response:miniAppJson({payload:data.payload,mode:\"DEMO\",status:\"paid\",login:data.login,password:data.password,\n      subscriptionExpiresAt:typeof data.subscriptionExpiresAt===\"string\"?data.subscriptionExpiresAt:null,websiteReady:true,handoffAvailable:false})};\n  } catch {\n    // Never log upstream response, keys, signed data, or plaintext credentials.\n    return {state:\"failed\" as const,response:miniAppJson({error:\"TEST_CORE_SYNC_PENDING\"},{status:503})};\n  }\n}\n"+'\nexport async function POST(req: NextRequest) {')
 s=once(s,'      const order = await createSubscriptionOrder({\n',"      // The exact existing paid DEMO is synchronized before any new checkout.\n      // This makes retry after an ambiguous response reuse the durable grant.\n      if (typeof body.initData !== \"string\") return miniAppJson({error:\"Invalid Telegram session\"},{status:401});\n      const priorSync = await syncTestCredential(body.initData, login);\n      if (priorSync.state === \"ready\" || priorSync.state === \"failed\") return priorSync.response;\n\n"+'      const order = await createSubscriptionOrder({\n')
 s=once(s,'      return miniAppJson({\n        payload: completed.payload,',"      // In explicit Core sync mode the normal order response is redacted by TEST backend.\n      // Do not deliver a password until the signed sync route has finalized the journal.\n      if (priorSync.state !== \"disabled\") {\n        const synced = await syncTestCredential(body.initData, login);\n        if (synced.state === \"ready\" || synced.state === \"failed\") return synced.response;\n        return miniAppJson({error:\"TEST_CORE_SYNC_PENDING\"},{status:503});\n      }\n\n"+'      return miniAppJson({\n        payload: completed.payload,')
 s=once(s,'        subscriptionExpiresAt: completed.subscription_expires_at,\n','        subscriptionExpiresAt: completed.subscription_expires_at,\n        ...(process.env.POTAPOFF_MINIAPP_TEST_PROFILE === "1" ? {websiteReady:false,handoffAvailable:false} : {}),\n')
 return s
def patch_resume(s):
 s=once(s,'from telegram_test_hard_delete import verified_resume_counts\ndef verified_counts(c):\n    return verified_resume_counts(c)\n','''from telegram_test_hard_delete import verified_resume_counts as legacy_verified_resume_counts
from test_lifecycle_config import load_test_lifecycle_env, DELETE_FLAG, SYNC_FLAG
def verified_counts(c):
    if os.environ.get(DELETE_FLAG) == '1' or os.environ.get(SYNC_FLAG) == '1':
        from telegram_test_hard_delete_general import verified_resume_counts
        return verified_resume_counts(c, legacy_guard=legacy_verified_resume_counts)
    return legacy_verified_resume_counts(c)
''')
 s=once(s,"source={'id':'telegram-test','label':'Telegram TEST only','kind':'sqlite','role':'core',","""lifecycle_back, lifecycle_front = load_test_lifecycle_env()
backenv.update(lifecycle_back)
frontenv.update(lifecycle_front)
source={'id':'telegram-test','label':'Telegram TEST only','kind':'sqlite','role':'core',""")
 return s
def main():
 a=argparse.ArgumentParser();a.add_argument('--runner',type=Path,required=True);a.add_argument('--backend',type=Path,required=True);a.add_argument('--checkout',type=Path,required=True);a.add_argument('--checkout-sha',required=True);a.add_argument('--out',type=Path,required=True);args=a.parse_args()
 assert sha(args.runner/'resume_existing_test_main_admin.py')==BASE_RESUME
 assert sha(args.runner/'miniapp_test_backend.py')==BASE_BACKEND
 assert sha(args.backend/'app/api/v1/auth.py')==BASE_AUTH
 assert sha(args.checkout)==args.checkout_sha and len(args.checkout_sha)==64
 if args.out.exists():raise RuntimeError('output must be new')
 args.out.mkdir(parents=True)
 files={'runner/resume_existing_test_main_admin.py':patch_resume((args.runner/'resume_existing_test_main_admin.py').read_text(encoding='utf-8-sig')),
        'frontend/app/api/miniapp/create-invoice/route.ts':patch_checkout(args.checkout.read_text(encoding='utf-8-sig'))}
 base=Path(__file__).parent
 for name in ('miniapp_test_backend.py','telegram_test_hard_delete_general.py','telegram_test_core_sync.py','test_lifecycle_routes.py','test_lifecycle_config.py'):
  files['runner/'+name]=(base/'runner'/(name+'.source' if name=='miniapp_test_backend.py' else name)).read_text()
 for name in ('page.tsx.source','messages.ts.source','test_browser.cjs.source'):
  files['r3/'+name]=((base.parent/'miniapp-test-preview'/'overlay/app/miniapp'/name) if name!='test_browser.cjs.source' else (base.parent/'miniapp-test-preview'/name)).read_text()
 for name,data in files.items():
  p=args.out/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_text(data,encoding='utf-8')
 (args.out/'manifest.json').write_text(json.dumps({name:sha(args.out/name) for name in files},indent=2))
if __name__=='__main__':main()

