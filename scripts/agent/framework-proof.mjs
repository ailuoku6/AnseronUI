import { nativeOwnership } from './native-ownership.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkReplay } from '../testing/generate-replay.mjs';

export function dependenciesAllowed(log, name) {
  const line = log.split('\n').find((l) => l.startsWith("'" + name + "' "));
  const deps = line?.match(/depends on axioms: \[([^\]]*)\]/)?.[1];
  return (
    line?.includes('does not depend on any axioms') ||
    deps?.split(', ').every((a) => ['propext', 'Quot.sound', 'Classical.choice'].includes(a))
  );
}
export function frameworkProof(sdk) {
  const load = (path) => readFileSync(join(sdk, path), 'utf8');
  checkReplay(false, load);
  const modules = Object.fromEntries(
    [
      'Expression',
      'Protocol',
      'Replay',
      'Safety',
      'Layout',
      'Memory',
      'Resources',
      'Ownership',
      'Jobs',
      'Discovery',
      'Business',
      'Compiler',
    ].map((m) => [m, load('formal/' + m + '.lean')]),
  );
  const required = {
    Replay:
      'ignoreAckExact rejectPacketExact advanceExact invalidDepsExact effectMismatchExact retryFlushExact dropCompletionExact visitedOwnerExact nearestProviderExact',
    Protocol:
      'ordered retained staleAck once resetFence recoveryBarrier wrongToken noResurrection stalePacket generations',
    Safety:
      'chunkAdmission chunkCompletion packetProjection ackActions ackProjection finalizeGate resetGates moduleAdmission moduleActions noLateResult cancelled settledOnce isolated hookCount hookQueue effectOrder removeOnce cleanupBound propRoundTrip inputPair childOrder commandGates keyedOrder reparent renderEquivalent hookOrder compareSlotsEq effectDeps eventAgreement traceAgreement projectionSafe',
    Layout:
      'monotonic measurement updatePrefix offsetCorrect searchInvariant searchCorrect visibleRows emptyWindow',
    Memory:
      'fresh disjoint sharedBinding unwinding finallyPreserves finallyOverrides scopeRestored shadowing inherited readonly accessorReceiver aliasWrite nonconfigurable lookupAfterSweep nanComparison signedZero identity frozenData defineRejected temporalDeadZone detachedUnreachable detachedCollected',
    Ownership: 'preserves translation inductionRule cleanWith slot recurring collection releaseAll bounded unbounded separated fenced soleOwner transferred throughService delivered stale exactlyOnce retirement missingCancel',
    Resources: 'compose doubleRelease afterRelease noEscape wrongHandle certify everyExit reject',
    Jobs: 'firstWins locked selfReject lateThen throwingGetter deferThen staleTicket tokenConsumed nestedThenable thenableOnce rejectionPropagation callbackThrows jobPriority cancelTimer flushGate hostFence stableSettle stableRegister stableFollow stableDeliver stableAssimilate stableResolve stableInvokeThen stableReaction stableJob stableTurn irreversible interleaving concurrentSettlement listenerOrder casResult atomicIsolation sharedSettlement lockHeld uniqueWinner',
    Discovery:
      'ownerGuards reuseGate providerGate saturation sound exactDiscovery untouched cleanStable discoveryComplete indexed structuralSeed topologyComplete drainInvariant queueComplete renderGate shadowProvider registerAll unregisterAll indexComplete notifyAll consumerDrain',
    Business: 'remainderCorrect product history',
    Compiler: 'arity popOperands simulation preserves certified specializeFields',
  };
  const names = [];
  for (const module of [...Object.keys(required), 'Expression']) {
    const source = modules[module];
    assert(!/\b(sorry|admit|axiom|unsafe|native_decide)\b/.test(source), module);
    if (module === 'Expression') continue;
    const theorems = [...source.matchAll(/^theorem (\w+)/gm)].map((m) => m[1]);
    for (const name of required[module].split(' ')) assert(theorems.includes(name), module + '.' + name);
    const prefix =
      {
        Replay: 'Replay.',
        Layout: 'Layout.',
        Compiler: 'Translation.',
        Business: 'Business.',
        Memory: 'JS.',
        Resources: 'Resources.',
        Ownership: 'Ownership.',
        Jobs: 'Jobs.',
        Discovery: 'Dirty.',
      }[module] ?? '';
    names.push(...theorems.map((n) => prefix + n));
  }

  const contracts = nativeOwnership(load);
  const statements = contracts.map(({claim},i) => {
    const id = 'nativeContract' + i;
    names.push(id);
    return 'theorem '+id+' : '+claim;
  });
  const audit = [...statements,...names.map((n) => '#print axioms ' + n)].join('\n');
  // Check the installed package with lean alone, without writing .olean
  // files into the SDK or resolving Lake dependencies from the app.
  const source =
    'import Std\n' +
    Object.values(modules)
      .map((s) => s.replace(/^import \w+\n/gm, '').replace(/^#print axioms .*$/gm, ''))
      .join('\n') +
    '\n' +
    audit +
    '\n';
  return { source, names, audit, contracts };
}
