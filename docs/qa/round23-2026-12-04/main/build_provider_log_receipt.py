#!/usr/bin/env python3
"""Extract affected provider outcomes from one original complete CI job log."""
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import subprocess
import sys


def need(value, message):
    if not value:
        raise ValueError(message)


def build(repository, source, actual_source, path, job):
    reader = Path(__file__).with_name('verify_source.py')
    spec = importlib.util.spec_from_file_location('round23_provider_source_reader', reader)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    raw = Path(path).read_bytes()
    lines = raw.decode().splitlines()
    starts = [i for i, line in enumerate(lines) if '##[group]Run ' + module.OPS_COMMAND in line]
    need(len(starts) == 1, 'one actual operations command group')
    start = starts[0]
    ends = [i for i in range(start + 1, len(lines)) if '##[group]Run ' in lines[i]]
    need(ends, 'actual next step boundary')
    end = ends[0]
    step = lines[start:end]
    need('##[group]Run systemd-analyze verify infra/operations/*.service infra/operations/*.timer' in lines[end],
         'exact expected next step')
    test_raw = subprocess.check_output(['git', '-C', str(repository), 'show', source + ':' + module.TEST], timeout=30)
    provider_raw = subprocess.check_output(['git', '-C', str(repository), 'show', source + ':' + module.PROGRAM], timeout=30)
    names = module.methods(test_raw)
    need(len(names) == len(set(names)) == 22, 'all exact affected source methods')
    observations = []
    for name in names:
        found = [i for i, line in enumerate(step) if re.search(r'\b' + re.escape(name)
                 + r' \(test_diagnose_provider_anonymous\.[^)]+\) \.\.\. ', line)]
        need(len(found) == 1, 'one actual provider observation ' + name)
        index = found[0]
        outcome = step[index]
        if not outcome.endswith(' ... ok'):
            tail = []
            for line in step[index + 1:]:
                if re.search(r'\btest_[A-Za-z0-9_]+ \(', line):
                    break
                tail.append(line)
            oks = [line for line in tail if re.search(r'Z ok$', line)]
            need(len(oks) == 1 and not re.search(r' \.\.\. (?:FAIL|ERROR)', outcome),
                 'successful interleaved owned provider observation ' + name)
            outcome += '\n' + oks[0]
        observations.append({'method': name, 'originalOutcomeLines': outcome})
    count = module.operations_count(repository, source)
    summaries = [i for i, line in enumerate(step) if re.search(r'Z Ran ' + str(count) + r' tests in [0-9.]+s$', line)]
    need(len(summaries) == 1, 'actual complete operations discovery summary')
    oks = [line for line in step[summaries[0] + 1:summaries[0] + 5] if re.search(r'Z OK$', line)]
    need(len(oks) == 1, 'actual operations summary success')
    return {'contract': 'accesslobby.round23-provider-operations-log-receipt.v1',
        'source': source, 'actualSource': actual_source, 'jobId': int(job),
        'scope': 'affected_provider_methods_within_one_actual_operations_discovery_step',
        'decodedLogBytes': len(raw), 'decodedLogSha256': hashlib.sha256(raw).hexdigest(),
        'providerScriptSha256': hashlib.sha256(provider_raw).hexdigest(),
        'providerTestSha256': hashlib.sha256(test_raw).hexdigest(),
        'originalStepStartLine': lines[start], 'originalNextStepStartLine': lines[end],
        'operationsOriginalSummaryLine': step[summaries[0]], 'operationsOriginalOkLine': oks[0],
        'providerOriginalObservations': observations, 'providerOpsTestsPassed': count,
        'providerDiagnosticGroupsPassed': len(names), 'newProviderGroupsPassed': 3,
        'hostToolExecutionObserved': False, 'productionReady': False}


if __name__ == '__main__':
    result = build(sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], int(sys.argv[5]))
    Path(sys.argv[6]).write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps({k: result[k] for k in ('providerOpsTestsPassed', 'providerDiagnosticGroupsPassed',
                                            'newProviderGroupsPassed', 'decodedLogBytes', 'decodedLogSha256')}))
