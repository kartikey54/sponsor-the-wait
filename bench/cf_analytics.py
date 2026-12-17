"""Read Worker invocations and CPU time for a time window from the Cloudflare GraphQL Analytics API.
Usage: python3 bench/cf_analytics.py START_ISO END_ISO   (token from CLOUDFLARE_API_TOKEN or the local wrangler login)"""
import json, os, re, sys, urllib.request, pathlib
ACCOUNT = os.environ.get("CF_ACCOUNT_ID", "ebbf1d4e8c75a70f1aa44677e8b6269f")
tok = os.environ.get("CLOUDFLARE_API_TOKEN")
if not tok:
    cfg = pathlib.Path.home() / "Library/Preferences/.wrangler/config/default.toml"
    tok = re.search(r'oauth_token = "([^"]+)"', cfg.read_text()).group(1)
q = """query($a:String!,$s:Time!,$e:Time!){viewer{accounts(filter:{accountTag:$a}){
 workersInvocationsAdaptive(limit:100,filter:{scriptName:"sponsor-the-wait",datetime_geq:$s,datetime_leq:$e}){
  sum{requests errors subrequests} quantiles{cpuTimeP50 cpuTimeP99 wallTimeP50 wallTimeP99} dimensions{status}}}}}"""
body = json.dumps({"query": q, "variables": {"a": ACCOUNT, "s": sys.argv[1], "e": sys.argv[2]}}).encode()
req = urllib.request.Request("https://api.cloudflare.com/client/v4/graphql", body, {"Authorization": "Bearer " + tok, "Content-Type": "application/json"})
print(json.dumps(json.load(urllib.request.urlopen(req)), indent=1))
