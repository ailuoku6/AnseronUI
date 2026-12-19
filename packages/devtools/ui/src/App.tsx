import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { ConsolePanel } from './components/ConsolePanel';
import { ElementsPanel } from './components/ElementsPanel';
import { NativeCallsPanel } from './components/NativeCallsPanel';
import { NetworkPanel } from './components/NetworkPanel';
import { SessionBar } from './components/SessionBar';
import type { NodeDto } from './protocol';
import { LIVE_SHOT_INTERVAL_MS } from './protocol';
import type { DevtoolsStore, SessionView } from './store';

type Tab = 'issues' | 'elements' | 'components' | 'console' | 'network' | 'native';

const EMPTY_NODES: Map<number, NodeDto> = new Map();

export function App({ store }: { store: DevtoolsStore }) {
  // The store mutates plain maps and bumps a version counter once per frame; this is what turns
  // those mutations into renders without copying thousands of nodes on every delta.
  useSyncExternalStore(store.subscribe, store.getVersion);

  const [tab, setTab] = useState<Tab>('elements');
  const [selectedId, setSelectedId] = useState<number | null>(null);

  useEffect(() => {
    store.connect();
  }, [store]);

  const session = store.active;
  const sessions = Array.from(store.sessions.values()).map((item) => item.summary);
  const nodes = session?.nodes ?? EMPTY_NODES;

  // A reload on the device yields a fresh pagerId, so a stale selection must not stick around.
  useEffect(() => {
    if (selectedId !== null && session && !session.nodes.has(selectedId)) {
      setSelectedId(null);
    }
  }, [session, selectedId]);

  const requestState = useCallback((ids: number[]) => store.sendCommand({ type: 'state', ids }), [store]);
  const requestFull = useCallback(() => store.sendCommand({ type: 'full' }), [store]);
  const requestShot = useCallback(
    (id: number, sample: number) => store.sendCommand({ type: 'shot', id, sample }),
    [store]
  );
  const requestLive = useCallback(
    (on: boolean, sample: number) =>
      store.sendCommand({ type: 'live', on, interval: LIVE_SHOT_INTERVAL_MS, sample }),
    [store]
  );

  return (
    <div className="app">
      <SessionBar
        connection={store.connection}
        sessions={sessions}
        activePagerId={store.activePagerId}
        device={session?.device ?? null}
        sampleMs={session?.summary.sampleMs ?? 1000}
        canSample={!!session?.summary.capabilities?.includes("sample")}
        onSelect={(pagerId) => {
          setSelectedId(null);
          store.selectSession(pagerId);
        }}
        onSampleChange={(value) => store.sendCommand({ type: 'sample', value })}
      />

      <div className="tab-bar">
        <TabButton id="elements" tab={tab} onClick={setTab} label="元素" count={nodes.size} />
        <TabButton id="components" tab={tab} onClick={setTab} label="组件" count={countCompose(session)} />
        <TabButton id="issues" tab={tab} onClick={setTab} label="问题" count={0} />
        <TabButton id="console" tab={tab} onClick={setTab} label="控制台" count={session?.logs.length ?? 0} />
        <TabButton id="network" tab={tab} onClick={setTab} label="网络" count={session?.network.length ?? 0} />
        <TabButton id="native" tab={tab} onClick={setTab} label="原生调用" count={session?.native?.length ?? 0} />
        <span style={{ flex: 1 }} />
        {store.lastError && <span className="badge">{store.lastError}</span>}
      </div>

      {!session ? (
        <div className="empty">
          等待 AnseronUI 页面接入。
          <br />
          <br />
          请先启动开发服务：<code>anseronui dev web</code>
          <br />
          然后在设备上打开页面。
        </div>
      ) : tab === 'issues' ? (
        <Issues key={session.summary.pagerId} pager={session.summary.pagerId} select={id=>{setSelectedId(id);setTab('elements')}} />
      ) : tab === 'console' ? (
        <ConsolePanel
          logs={session.logs}
          droppedLogs={session.summary.droppedLogs ?? 0}
          onClear={() => store.clearActiveBuffers("logs")}
        />
      ) : tab === 'network' ? (
        <NetworkPanel
          network={session.network}
          sessionKey={session.summary.pagerId}
          onClear={() => store.clearActiveBuffers("network")}
        />
      ) : tab === 'native' ? (
        <NativeCallsPanel native={session.native ?? []} onClear={() => store.clearActiveBuffers("native")} />
      ) : (
        <ElementsPanel
          key={`${tab}-${session.summary.pagerId}-${session.summary.firstSeenAt}`}
          nodes={nodes}
          composeOnly={tab === 'components'}
          selectedId={selectedId}
          onSelectedIdChange={setSelectedId}
          stateNodeIds={dumpedStateIds(nodes)}
          onRequestState={requestState}
          onRequestFull={requestFull}
          canCapture={!!session.summary.capabilities?.includes("shot")}
          screenshot={session.screenshot}
          canSetSupported={store.serverCapabilities.includes('propSchemaV1') && !!session.summary.capabilities?.includes('propSchemaV1')}
          onQueryProps={(id) => store.queryProps(id, session.summary.pagerId)}
          onSetSupported={(id, key, value, token) => store.editNode(id, 'p', key, value, token, session.summary.pagerId)}
          onEdit={(id, target, key, value) => store.editNode(id, target, key, value, undefined, session.summary.pagerId)}
          onCapture={requestShot}
          onLive={requestLive}
        />
      )}
    </div>
  );
}

/** Nodes whose member variables the device has already dumped. */
function dumpedStateIds(nodes: Map<number, NodeDto>): number[] {
  const ids: number[] = [];
  for (const node of nodes.values()) {
    if (node.s || node.as) ids.push(node.id);
  }
  return ids;
}

function countCompose(session: SessionView | null): number {
  if (!session) return 0;
  let count = 0;
  for (const node of session.nodes.values()) {
    if (node.cv) count += 1;
  }
  return count;
}

function TabButton({
  id,
  tab,
  label,
  count,
  onClick,
}: {
  id: Tab;
  tab: Tab;
  label: string;
  count: number;
  onClick: (tab: Tab) => void;
}) {
  return (
    <button className={tab === id ? 'active' : ''} onClick={() => onClick(id)}>
      {label}
      <span className="badge">{count}</span>
    </button>
  );
}

function Issues({pager,select}:{pager:string;select:(id:number)=>void}){
  const [items,setItems]=useState<{id:number;code:string;severity:string;suggestion:string}[]>([]);
  const [filter,setFilter]=useState('');
  const [status,setStatus]=useState('加载中');
  useEffect(()=>{
    const controller=new AbortController();
    async function refresh(){
      try{
        const results=await Promise.all(['layout','accessibility'].map(async name=>{
          const response=await fetch('/__anseronui_devtools/api/inspect/'+name+'?pagerId='+encodeURIComponent(pager),{signal:controller.signal});
          if(!response.ok)throw Error('页面已离线');
          return response.json();
        }));
        setItems(results.flatMap(r=>r.issues));setStatus('快照 #'+results[0].version);
      }catch(e){if(!controller.signal.aborted)setStatus(String(e))}
    }
    void refresh();
    const id=setInterval(refresh,2000);
    return ()=>{controller.abort();clearInterval(id)};
  },[pager]);
  return <section style={{padding:16,overflow:'auto'}}><select aria-label="严重程度" value={filter} onChange={e=>setFilter(e.target.value)}>
    <option value="">全部</option><option value="warning">警告</option><option value="error">错误</option></select> {status}
    {items.filter(i=>!filter||i.severity===filter).map(i=><p key={i.id+i.code}>
      <button onClick={()=>select(i.id)}>#{i.id} {i.code}</button> {i.suggestion}</p>)}
  </section>;
}
