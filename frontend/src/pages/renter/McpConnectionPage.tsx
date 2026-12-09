import { useEffect, useState } from 'react';
import type { BookingApi, McpStatus } from '../../api';

type Connection = { state: 'loading' | 'unavailable' } | { state: 'ready'; status: McpStatus };

export function McpConnectionPage({ loadStatus }: { loadStatus: BookingApi['mcpStatus'] }) {
  const [connection, setConnection] = useState<Connection>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [copyMessage, setCopyMessage] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    loadStatus(controller.signal).then((status) => {
      if (controller.signal.aborted) return;
      if (status?.transport !== 'streamable-http' || typeof status.endpoint !== 'string' ||
        !status.endpoint.trim() || !Array.isArray(status.tools) || !status.tools.every((tool) => typeof tool === 'string')) {
        setConnection({ state: 'unavailable' });
        return;
      }
      setConnection({ state: 'ready', status });
    }).catch(() => {
      if (!controller.signal.aborted) setConnection({ state: 'unavailable' });
    });
    return () => controller.abort();
  }, [loadStatus, attempt]);

  function retry() {
    setConnection({ state: 'loading' });
    setAttempt((value) => value + 1);
  }

  async function copyEndpoint(endpoint: string) {
    setCopyMessage('');
    try {
      await navigator.clipboard.writeText(endpoint);
      setCopyMessage('Endpoint copied.');
    } catch {
      setCopyMessage('Could not copy the endpoint. Select and copy it manually.');
    }
  }

  return (
    <section className="card mcp-connection" aria-labelledby="mcp-heading">
      <header>
        <h1 id="mcp-heading">MCP Connection</h1>
        <p role="status">{connection.state === 'loading' ? 'Loading MCP connection details…' : ''}</p>
      </header>
      {connection.state === 'unavailable' && <div>
        <p className="error" role="alert">MCP connection details are unavailable.</p>
        <button type="button" onClick={retry}>Try again</button>
      </div>}
      {connection.state === 'ready' && <>
        <div>
          <label htmlFor="mcp-endpoint">MCP endpoint</label>
          <div className="mcp-endpoint">
            <input id="mcp-endpoint" type="text" value={connection.status.endpoint} readOnly />
            <button type="button" onClick={() => void copyEndpoint(connection.status.endpoint)}>Copy endpoint</button>
          </div>
          <p role="status">{copyMessage}</p>
        </div>
        <section aria-labelledby="mcp-setup-heading">
          <h2 id="mcp-setup-heading">Connect your MCP client</h2>
          <ol>
            <li>Choose <strong>Streamable HTTP</strong> as the transport and enter the endpoint above.</li>
            <li>Set the <code>Authorization</code> header to <code>Bearer &lt;renter-session-token&gt;</code>,
              replacing the placeholder with your renter session token.</li>
          </ol>
        </section>
        <section aria-labelledby="mcp-tools-heading">
          <h2 id="mcp-tools-heading">Available tools</h2>
          {connection.status.tools.length ? <ul>
            {connection.status.tools.map((tool) => <li key={tool}><code>{tool}</code></li>)}
          </ul> : <p>No tools are available.</p>}
        </section>
      </>}
    </section>
  );
}
