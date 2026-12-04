#!/usr/bin/env python3
"""Extract narrow new-tool observations from one original decoded CI job log."""
import ast
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys


def require(value, message):
    if not value:
        raise ValueError(message)


def build(repository, source, path, job):
    raw = Path(path).read_bytes()
    text = raw.decode()
    lines = text.splitlines()
    groups = {}
    names = {'monitor': 'test_inspect_monitor_receipt', 'provider': 'test_diagnose_provider_anonymous',
             'archiveOwnedElf': 'test_inspect_native_postgres', 'nativeFixtureReporter': 'test_ci_native_postgres_inspection'}
    expected = {'monitor': 19, 'provider': 19, 'archiveOwnedElf': 10, 'nativeFixtureReporter': 1}
    for kind, module in names.items():
        blob = subprocess.check_output(['git', '-C', repository, 'show', source + ':infra/operations/' + module + '.py'])
        methods = [node.name for node in ast.walk(ast.parse(blob)) if isinstance(node, ast.FunctionDef) and node.name.startswith('test_')]
        require(len(methods) == expected[kind], 'exact current test source group ' + kind)
        observations = []
        for method in methods:
            found = [i for i, line in enumerate(lines) if re.search(r'\b' + re.escape(method) + r' \(' + re.escape(module) + r'\.[^)]+\) \.\.\. ', line)]
            require(len(found) == 1, 'one actual test observation ' + method)
            index = found[0]
            # Owned TLS fixtures can print a server reset between unittest's
            # test-name prefix and its final 'ok'. Preserve that continuation.
            outcome = lines[index]
            if not outcome.endswith(' ... ok'):
                tail = []
                for line in lines[index + 1:]:
                    if re.search(r'\btest_[A-Za-z0-9_]+ \(', line):
                        break
                    tail.append(line)
                oks = [line for line in tail if re.search(r'Z ok$', line)]
                require(len(oks) == 1 and not re.search(r' \.\.\. (?:FAIL|ERROR)', outcome), 'successful interleaved fixture observation ' + method)
                outcome += '\n' + oks[0]
            observations.append({'method': method, 'originalOutcomeLines': outcome})
        groups[kind] = observations
    summaries = [i for i, line in enumerate(lines) if re.search(r'Z Ran 209 tests in [0-9.]+s$', line)]
    require(len(summaries) == 1 and any(re.search(r'Z OK$', line) for line in lines[summaries[0] + 1:summaries[0] + 5]),
            'actual full operations discovery 209 pass')
    test_source = subprocess.check_output(['git', '-C', repository, 'show', source + ':examples/reference-consumer/test/inspect-runtime.test.mjs']).decode()
    literals = re.findall(r"(?:^test|await t\.test)\('([^']+)'", test_source, flags=re.M)
    matrix = test_source.split('for (const [value, stage, category] of [', 1)[1].split(']) await t.test(value', 1)[0]
    dynamic = re.findall(r"\['([^']+)',", matrix) + ['discovery_slow_headers', 'discovery_slow_body']
    node_names = literals + dynamic
    require(len(node_names) == len(set(node_names)) == 31, '31 exact current Node source cases')
    node_observations = []
    for name in node_names:
        hits = [line for line in lines if name in line and ('✔' in line or '✓' in line or re.search(r'\bok [0-9]+ - ', line))]
        require(bool(hits) and not any('not ok' in line for line in hits), 'actual Node pass observation ' + name)
        node_observations.append({'name': name, 'originalOutcomeLine': hits[0]})
    versions = [line for line in lines if re.search(r'\bnode: v24\.22\.3\b', line)]
    require(bool(versions), 'observed actual setup-node runtime')
    return {'contract': 'accesslobby.round21-narrow-verify-log.v1', 'source': source, 'jobId': job,
            'scope': 'narrow_new_tool_test_log_observations_only', 'decodedLogBytes': len(raw),
            'decodedLogSha256': hashlib.sha256(raw).hexdigest(), 'operationsDiscoveryGroupsPassed': 209,
            'operationsOriginalSummaryLine': lines[summaries[0]],
            'newPythonGroupsPassed': {k: len(v) for k, v in groups.items() if k != 'nativeFixtureReporter'},
            'newFixtureReporterGroupsPassed': 1, 'pythonOriginalObservations': groups,
            'consumerReaderObservedPassed': True, 'consumerReaderGroupsPassed': 31,
            'nodeOriginalObservations': node_observations, 'observedNodeVersion': '24.22.3',
            'originalNodeVersionLine': versions[0], 'hostInstallationAccepted': False,
            'databaseRestored': False, 'recoverabilityAccepted': False, 'productionReady': False, 'liveChanges': False}


if __name__ == '__main__':
    result = build(sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]))
    Path(sys.argv[5]).write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps({key: result[key] for key in ('operationsDiscoveryGroupsPassed', 'newPythonGroupsPassed',
                                                  'consumerReaderGroupsPassed', 'newFixtureReporterGroupsPassed')}))
