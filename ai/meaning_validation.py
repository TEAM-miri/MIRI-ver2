"""Server-side contextual-meaning review. One optional paid call per vocabulary batch.
No DB writes. Operational errors raise MeaningValidationError and never become pass.
"""
import argparse
import hashlib
import json
import math
import os
import time
from pathlib import Path
import requests
if __package__:
    from . import vocabulary as v
else:
    import vocabulary as v

PROMPT_VERSION='miri-meaning-check-1.0.0'
SCHEMA_VERSION='miri-meaning-check-1.0'
PROMPT=(Path(__file__).parent/'prompts/meaning_validation_v1.txt').read_text(encoding='utf-8')
PROMPT_SHA256=hashlib.sha256(PROMPT.encode()).hexdigest()
MAX_CHARS=12000
MAX_ITEMS=50
RESPONSE_SCHEMA={
    'type':'object','additionalProperties':False,'required':['results'],
    'properties':{'results':{'type':'array','items':{
        'type':'object','additionalProperties':False,'required':['item_index','status','reason'],
        'properties':{'item_index':{'type':'integer'},'status':{'type':'string','enum':['pass','fail','uncertain']},'reason':{'type':'string'}}}}}}

class MeaningValidationError(Exception):
    def __init__(self,code):self.code=code;super().__init__(code)

def prepare_input(result):
    if not isinstance(result,dict):raise MeaningValidationError('MEANING_INVALID_INPUT')
    text=result.get('extracted_text');items=result.get('vocabulary');meta=result.get('metadata')
    if not isinstance(text,str) or not isinstance(items,list) or not isinstance(meta,dict):
        raise MeaningValidationError('MEANING_INVALID_INPUT')
    source_language=meta.get('source_language');meaning_language=meta.get('meaning_language')
    if source_language not in v.LANGUAGES or meaning_language not in v.LANGUAGES:
        raise MeaningValidationError('MEANING_INVALID_LANGUAGE')
    if len(text)>MAX_CHARS or len(items)>MAX_ITEMS:
        raise MeaningValidationError('MEANING_INPUT_LIMIT')
    try:v.validate_output({'vocabulary':items},text,source_language=source_language,word_count=MAX_ITEMS)
    except v.AIError as e:raise MeaningValidationError('MEANING_INPUT_'+e.code) from None
    # Whitelist authoritative content; ignore any caller-supplied semantic verdict.
    return {'source_text':text,'source_language':source_language,'meaning_language':meaning_language,
            'items':[{'item_index':i,**{key:item[key] for key in v.FIELDS}} for i,item in enumerate(items)]}

def input_hash(payload):
    data=json.dumps(payload,ensure_ascii=False,sort_keys=True,separators=(',',':'))
    return hashlib.sha256(data.encode('utf-8')).hexdigest()

def build_request(result,*,model,max_tokens=4096):
    payload=prepare_input(result)
    if not isinstance(model,str) or not model.strip():raise MeaningValidationError('MEANING_MODEL_REQUIRED')
    if type(max_tokens) is not int or max_tokens<1:raise MeaningValidationError('MEANING_INVALID_MAX_TOKENS')
    return {'model':model.strip(),'max_tokens':max_tokens,'system':PROMPT,
            'messages':[{'role':'user','content':json.dumps(payload,ensure_ascii=False)}],
            'output_config':{'format':{'type':'json_schema','schema':RESPONSE_SCHEMA}}}

def validate_output(data,count):
    if not isinstance(data,dict) or set(data)!={'results'} or not isinstance(data['results'],list):
        raise MeaningValidationError('MEANING_INVALID_SCHEMA')
    rows=data['results']
    if len(rows)!=count:raise MeaningValidationError('MEANING_INCOMPLETE_RESULTS')
    for i,row in enumerate(rows):
        if not isinstance(row,dict) or set(row)!={'item_index','status','reason'}:
            raise MeaningValidationError('MEANING_INVALID_SCHEMA')
        if type(row['item_index']) is not int or row['item_index']!=i:
            raise MeaningValidationError('MEANING_INVALID_ITEM_ORDER')
        if row['status'] not in ('pass','fail','uncertain'):
            raise MeaningValidationError('MEANING_INVALID_STATUS')
        if not isinstance(row['reason'],str) or not row['reason'].strip():
            raise MeaningValidationError('MEANING_MISSING_REASON')
    return rows

def parse_message(message,count):
    if not isinstance(message,dict):raise MeaningValidationError('MEANING_INVALID_RESPONSE')
    if not isinstance(message.get('stop_reason'), str):
        raise MeaningValidationError('MEANING_UNEXPECTED_STOP')
    if message.get('stop_reason')!='end_turn':
        raise MeaningValidationError({'max_tokens':'MEANING_TRUNCATED','refusal':'MEANING_REFUSAL'}.get(message.get('stop_reason'),'MEANING_UNEXPECTED_STOP'))
    blocks=message.get('content')
    if not isinstance(blocks,list) or any(not isinstance(b,dict) for b in blocks):
        raise MeaningValidationError('MEANING_INVALID_RESPONSE')
    parts=[b.get('text') for b in blocks if b.get('type')=='text']
    if not parts or any(not isinstance(t,str) for t in parts):raise MeaningValidationError('MEANING_EMPTY_RESPONSE')
    try:data=json.loads(''.join(parts))
    except ValueError:raise MeaningValidationError('MEANING_INVALID_JSON') from None
    return validate_output(data,count)

def validate_meanings(result,*,model,api_key,timeout=45,max_tokens=4096):
    request=build_request(result,model=model,max_tokens=max_tokens)
    payload=prepare_input(result)
    if type(timeout) not in (int,float) or not math.isfinite(timeout) or timeout<=0:
        raise MeaningValidationError('MEANING_INVALID_TIMEOUT')
    metadata={'prompt_version':PROMPT_VERSION,'prompt_sha256':PROMPT_SHA256,'requested_model':model,
              'generation_model':result['metadata'].get('model'),'generation_prompt_version':result['metadata'].get('prompt_version'),
              'source_language':payload['source_language'],'meaning_language':payload['meaning_language'],
              'judgment_type':'llm_review_not_ground_truth','human_verified':False}
    base={'schema_version':SCHEMA_VERSION,'input_sha256':input_hash(payload),'results':[]}
    if not payload['items']:
        return {**base,'status':'no_candidates','metadata':{**metadata,'api_called':False,'model':None,'llm_ms':0,'usage':{}}}
    if not isinstance(api_key,str) or not api_key.strip():raise MeaningValidationError('MEANING_KEY_REQUIRED')
    started=time.monotonic()
    try:
        response=requests.post('https://api.anthropic.com/v1/messages',headers={'x-api-key':api_key.strip(),'anthropic-version':'2023-06-01','content-type':'application/json'},json=request,timeout=timeout,allow_redirects=False)
    except requests.Timeout:raise MeaningValidationError('MEANING_TIMEOUT') from None
    except requests.RequestException:raise MeaningValidationError('MEANING_CONNECTION_ERROR') from None
    if response.status_code!=200:raise MeaningValidationError(f'MEANING_HTTP_{response.status_code}')
    try:message=response.json()
    except ValueError:raise MeaningValidationError('MEANING_INVALID_RESPONSE') from None
    rows=parse_message(message,len(payload['items']))
    return {**base,'status':'completed','results':rows,'metadata':{**metadata,'api_called':True,'model':message.get('model'),
            'llm_ms':round((time.monotonic()-started)*1000),'usage':message.get('usage',{})}}

def server_decisions(result,report):
    """Call ONLY with a report produced/trusted by the backend, never from an HTTP client.
    A hash binds content but is NOT authentication. No automatic DB writes.
    """
    payload=prepare_input(result)
    if not isinstance(report,dict) or report.get('schema_version')!=SCHEMA_VERSION or report.get('status') not in ('completed','no_candidates'):
        raise MeaningValidationError('MEANING_REPORT_NOT_COMPLETED')
    meta=report.get('metadata')
    if not isinstance(meta,dict) or (report['status']=='completed' and meta.get('api_called') is not True):
        raise MeaningValidationError('MEANING_REPORT_NOT_ACTUAL_REVIEW')
    if report.get('input_sha256')!=input_hash(payload):raise MeaningValidationError('MEANING_INPUT_HASH_MISMATCH')
    rows=validate_output({'results':report.get('results')},len(payload['items']))
    if report['status']=='no_candidates' and rows:raise MeaningValidationError('MEANING_INVALID_SCHEMA')
    return [{'item_index':r['item_index'],'in_source':True,'meaning_status':r['status'],
             'meaning_pass':True if r['status']=='pass' else False if r['status']=='fail' else None,
             'eligible_to_store':r['status']=='pass','reason':r['reason']} for r in rows]

def main():
    from dotenv import load_dotenv
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('input',type=Path);p.add_argument('--output',type=Path,required=True)
    p.add_argument('--timeout',type=float,default=45);p.add_argument('--max-tokens',type=int,default=4096)
    p.add_argument('--dry-run',action='store_true')
    a=p.parse_args()
    if a.output.exists():raise MeaningValidationError('MEANING_OUTPUT_EXISTS')
    result=json.loads(a.input.read_text(encoding='utf-8-sig'))
    load_dotenv(Path(__file__).with_name('.env'))
    model=os.getenv('CLAUDE_VALIDATION_MODEL') or os.getenv('CLAUDE_MODEL','')
    if a.dry_run:
        output={'artifact_kind':'dry_run_request_not_model_output','request':build_request(result,model=model,max_tokens=a.max_tokens)}
    else:output=validate_meanings(result,model=model,api_key=os.getenv('ANTHROPIC_API_KEY',''),timeout=a.timeout,max_tokens=a.max_tokens)
    a.output.parent.mkdir(parents=True,exist_ok=True)
    with a.output.open('x',encoding='utf-8') as f:json.dump(output,f,ensure_ascii=False,indent=2)
    print('저장:',a.output)

if __name__=='__main__':
    try:main()
    except MeaningValidationError as e:raise SystemExit(e.code) from None
    except (OSError,ValueError,TypeError):raise SystemExit('MEANING_FILE_OR_DATA_ERROR') from None
