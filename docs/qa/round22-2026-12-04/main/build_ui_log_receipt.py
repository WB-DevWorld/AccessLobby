#!/usr/bin/env python3
"""Narrow actual production-UI step observations from original decoded job logs."""
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys


def build(repository, source, actual_source, log_path, job_id):
    raw = Path(log_path).read_bytes()
    lines = raw.decode().splitlines()
    git = lambda path: subprocess.check_output(['git', '-C', repository, 'show', source + ':' + path])
    script = git('infra/scripts/ui-browser-smoke.mjs')
    names = [n for n in re.findall(r"await check\('([^']+)'", script.decode()) if not n.startswith('automated WCAG checks')]
    if len(names) != len(set(names)) or len(names) != 15:
        raise ValueError('fifteen_exact_production_groups_required')
    starts = [i for i, s in enumerate(lines) if '##[group]Run node infra/scripts/ui-browser-smoke.mjs' in s]
    if len(starts) != 1:
        raise ValueError('one_original_UI_step_required')
    start = starts[0]
    done = [i for i in range(start + 1, len(lines)) if lines[i].endswith('Z Production UI browser smoke passed. Screenshots and report: artifacts/ui-refinement')]
    if len(done) != 1:
        raise ValueError('one_actual_UI_completion_required')
    end = done[0]
    section = lines[start + 1:end]
    if any('##[group]Run ' in s for s in section) or any(re.search(r'Z FAIL ', s) for s in section):
        raise ValueError('uninterrupted_successful_UI_step_required')
    observed = [s for s in section if 'Z PASS ' in s]
    if len(observed) != 15 or not all(line.endswith('Z PASS ' + name) for line, name in zip(observed, names)):
        raise ValueError('all_fifteen_original_same_step_pass_lines_required')
    return {'contract': 'accesslobby.round22-production-ui-log.v1', 'source': source, 'actualUiSource': actual_source,
            'jobId': job_id, 'decodedLogBytes': len(raw), 'decodedLogSha256': hashlib.sha256(raw).hexdigest(),
            'uiScriptSha256': hashlib.sha256(script).hexdigest(), 'styleCssSha256': hashlib.sha256(git('apps/web/app/style.css')).hexdigest(),
            'originalStepStartLine': lines[start], 'originalSuccessLine': lines[end], 'originalGroupPassLines': observed,
            'compiledProductionUiGroupsPassed': 15, 'identityApi': 'owned_loopback_synthetic',
            'realIamAcceptance': False, 'physicalDeviceAccepted': False, 'publishedImageBehaviorAccepted': False,
            'hostInstallationAccepted': False, 'productionReady': False, 'liveChanges': False}


if __name__ == '__main__':
    result = build(sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], int(sys.argv[5]))
    Path(sys.argv[6]).write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps({'groups': result['compiledProductionUiGroupsPassed'], 'decodedLogSha256': result['decodedLogSha256']}))
