import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const origin = 'https://cad.onshape.com';
const onshapeId = /^[a-f0-9]{24}$/i;
const selectionId = /^[A-Za-z0-9_+./=-]{1,160}$/;

function id(value, label) {
  if (typeof value !== 'string' || !onshapeId.test(value)) throw new Error('Missing or invalid ' + label + '.');
  return value;
}

function encodedSelection(value, label) {
  if (!selectionId.test(value ?? '')) throw new Error('Missing or invalid ' + label + '.');
  return encodeURIComponent(value);
}

export function selectionFrom(params) {
  if (params.get('server') && ![origin, 'cad.onshape.com'].includes(params.get('server'))) {
    throw new Error('This helper is configured for cad.onshape.com.');
  }
  const doc = id(params.get('doc'), 'Onshape document ID');
  const workspace = id(params.get('workspace'), 'Onshape workspace or version ID');
  const context = params.get('context');
  if (context !== 'w' && context !== 'v') throw new Error('Onshape must pass a workspace or version.');
  const source = id(params.get('element'), 'Onshape source tab ID');
  const part = params.get('part')?.replaceAll(' ', '+') ?? '';
  const configuration = params.get('configuration') ?? '';
  if (configuration.length > 2000) throw new Error('Onshape configuration is too long.');
  const mode = params.get('mode') || 'part';
  if (mode === 'part') {
    encodedSelection(part, 'Onshape part ID');
    return { doc, context, workspace, source, part, configuration };
  }
  if (mode !== 'instance') throw new Error('Select a part or an assembly part instance.');
  const tab = id(params.get('tab'), 'assembly tab ID');
  const rawPath = params.get('path')?.replaceAll(' ', '+') ?? '';
  if (!rawPath || rawPath.length > 3000) throw new Error('The extension did not supply the assembly occurrence path.');
  let path;
  try {
    path = JSON.parse(rawPath);
  } catch {
    path = rawPath.split(/[;,]/);
  }
  if (!Array.isArray(path) || !path.length || path.some((entry) => typeof entry !== 'string' || !selectionId.test(entry))) {
    throw new Error('Could not read the selected assembly occurrence path.');
  }
  return { doc, context, workspace, source, part, configuration, tab, path };
}

function contextPath(spec) {
  return `d/${spec.doc}/${spec.context}/${spec.workspace}`;
}

export function resolveOccurrence(selection, assembly) {
  let parent = assembly.rootAssembly;
  let instance;
  for (const [index, nodeId] of selection.path.entries()) {
    instance = parent?.instances?.find((item) => item.id === nodeId);
    if (!instance || instance.suppressed) throw new Error('The selected instance is missing or suppressed.');
    if (index < selection.path.length - 1) {
      const candidates = (assembly.subAssemblies ?? []).filter((item) =>
        item.elementId === instance.elementId && item.documentId === instance.documentId &&
        item.documentMicroversion === instance.documentMicroversion &&
        item.fullConfiguration === instance.fullConfiguration);
      if (candidates.length !== 1) throw new Error('Could not uniquely resolve the selected subassembly configuration.');
      parent = candidates[0];
    }
  }
  if (!instance || instance.type !== 'Part' || !instance.partId) throw new Error('Choose a single solid part instance.');
  return {
    doc: id(instance.documentId, 'source document ID'),
    context: 'm',
    workspace: id(instance.documentMicroversion, 'source microversion'),
    source: id(instance.elementId, 'source Part Studio ID'),
    part: instance.partId,
    configuration: instance.configuration ?? instance.fullConfiguration ?? '',
  };
}

async function makeClient() {
  const modules = join(homedir(), '.codex/onshape-mcp/node_modules');
  const require = createRequire(join(modules, '@gpambrozio/onshape-mcp/package.json'));
  let credential;
  let clientModule;
  let providerModule;
  try {
    const { Entry } = require('@napi-rs/keyring');
    credential = JSON.parse(new Entry('codex-onshape-mcp', 'cad.onshape.com').getPassword());
    [clientModule, providerModule] = await Promise.all([
      import(pathToFileURL(join(modules, '@gpambrozio/onshape-mcp/dist/api/client.js')).href),
      import(pathToFileURL(join(modules, '@gpambrozio/onshape-mcp/dist/auth/provider.js')).href),
    ]);
  } catch {
    throw new Error('The Codex Onshape connection is unavailable. Check that the local MCP and its Keychain entry are installed.');
  }
  if (!credential?.accessKey || !credential?.secretKey) throw new Error('The Codex Onshape Keychain entry is incomplete.');
  return new clientModule.OnshapeClient(providerModule.createAuthProvider({
    kind: 'apiKey', baseUrl: origin, accessKey: credential.accessKey, secretKey: credential.secretKey,
  }));
}

export async function exportSelectedPart(selection, client) {
  client ??= await makeClient();
  let context = selection;
  if (selection.path) {
    const assembly = await client.get(`/api/v6/assemblies/${contextPath(selection)}/e/${selection.tab}`, {
      configuration: selection.configuration || undefined,
      includeMateFeatures: false,
      includeMateConnectors: false,
    });
    context = resolveOccurrence(selection, assembly);
  }

  const part = encodedSelection(context.part, 'Onshape part ID');
  const config = context.configuration === 'default' ? undefined : context.configuration || undefined;
  const { buffer } = await client.getBinary(
    `/api/v6/parts/${contextPath(context)}/e/${context.source}/partid/${part}/stl`,
    { mode: 'binary', units: 'millimeter', scale: 1, resolution: 'medium', configuration: config },
    'application/vnd.onshape.v1+octet-stream',
  );
  if (buffer.length < 84) throw new Error('Onshape returned an empty or invalid STL.');
  const faces = buffer.readUInt32LE(80);
  if (!faces || 84 + 50 * faces !== buffer.length) throw new Error('Onshape did not return a valid binary STL.');
  return { buffer, part: context.part };
}
