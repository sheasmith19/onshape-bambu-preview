import { execFile } from 'node:child_process';
import { chmod, link, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';

const run = promisify(execFile);
const app = process.env.BAMBU_STUDIO_APP || '/Applications/BambuStudio.app';
const resources = join(app, 'Contents/Resources/profiles/BBL');
const prefs = ['BambuStudio', 'BambuStudioBeta'].map((name) =>
  join(homedir(), 'Library/Application Support', name, 'BambuStudio.conf'));
const outputRoot = process.env.ONSHAPE_BAMBU_OUTPUT || join(homedir(), 'Documents/Onshape Print Previews');

function profileName(value) {
  if (typeof value !== 'string' || !value || value.includes('/') || value.includes('\\') || value.includes('\0')) {
    throw new Error('Invalid Bambu Studio preset name.');
  }
  return value;
}

async function preset(type, name, seen = new Set()) {
  name = profileName(name);
  if (seen.has(name)) throw new Error('Bambu Studio preset inheritance is circular.');
  seen.add(name);
  let profile;
  try {
    profile = JSON.parse(await readFile(join(resources, type, name + '.json'), 'utf8'));
  } catch {
    throw new Error(`The Bambu system ${type} preset “${name}” was not found. Configure a stock preset or provide a full exported settings file.`);
  }
  const { inherits, ...own } = profile;
  const parent = inherits ? await preset(type, inherits, seen) : {};
  return { ...parent, ...own };
}

async function settings(directory) {
  if (process.env.BAMBU_MACHINE_SETTINGS && process.env.BAMBU_PROCESS_SETTINGS) {
    return {
      machine: process.env.BAMBU_MACHINE_SETTINGS,
      process: process.env.BAMBU_PROCESS_SETTINGS,
      filament: process.env.BAMBU_FILAMENT_SETTINGS,
    };
  }
  let active;
  try {
    active = JSON.parse(await readFile(prefs[0], 'utf8')).presets;
  } catch {
    throw new Error('Open Bambu Studio and choose printer and process presets once.');
  }
  const machineName = process.env.BAMBU_MACHINE_PRESET || active?.machine;
  const processName = process.env.BAMBU_PROCESS_PRESET || active?.process;
  const filamentName = process.env.BAMBU_FILAMENT_PRESET ||
    (Array.isArray(active?.filaments) ? active.filaments[0] : undefined);
  const names = { machine: machineName, process: processName, filament: filamentName };
  const output = {};
  for (const [type, name] of Object.entries(names)) {
    if (!name && type === 'filament') continue;
    const profile = await preset(type, name);
    if (type === 'machine') profile.printer_settings_id = name;
    if (type === 'process') profile.print_settings_id = name;
    if (type === 'filament') profile.filament_settings_id = [name];
    const path = join(directory, type + '.json');
    await writeFile(path, JSON.stringify(profile), { mode: 0o600 });
    output[type] = path;
  }
  return output;
}

export async function createProject(buffer, part, { open = true } = {}) {
  await mkdir(outputRoot, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(join(outputRoot, '.work-'));
  const filename = 'Onshape-' + part.replace(/[^A-Za-z0-9_-]/g, '_') + '-' +
    new Date().toISOString().replaceAll(':', '-') + '-' + dir.split('-').at(-1) + '.3mf';
  const file = join(outputRoot, filename);
  try {
    const input = join(dir, filename.replace(/\.3mf$/, '.stl'));
    await writeFile(input, buffer, { mode: 0o600 });
    const profiles = await settings(dir);
    const args = ['--debug', '0', '--load-settings', profiles.machine + ';' + profiles.process];
    if (profiles.filament) args.push('--load-filaments', profiles.filament);
    args.push('--export-3mf', filename, '--outputdir', dir, input);
    try {
      await run(join(app, 'Contents/MacOS/BambuStudio'), args, { timeout: 90000, maxBuffer: 128 * 1024 });
    } catch (error) {
      throw new Error('Bambu Studio could not create the one-plate project' +
        (error.code === 'ENOENT' ? '. Check the application path.' : '. Check the configured printer and process presets.'));
    }
    const candidate = join(dir, filename);
    const { stdout } = await run('/usr/bin/unzip', ['-p', candidate, 'Metadata/model_settings.config']);
    if ((stdout.match(/<plate(?:\s[^>]*)?>/g) ?? []).length !== 1 || (stdout.match(/<model_instance>/g) ?? []).length !== 1) {
      throw new Error('The generated file did not contain exactly one populated plate.');
    }
    await chmod(candidate, 0o600);
    await link(candidate, file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  if (open) await openProject(file);
  return file;
}

async function studioPreferences() {
  const values = await Promise.allSettled(prefs.map(async (path) => JSON.parse(await readFile(path, 'utf8'))));
  return values.flatMap((item) => item.status === 'fulfilled' ? [item.value] : []);
}

async function openProject(file) {
  function saved(message) {
    return Object.assign(new Error(message), { previewFile: file });
  }
  const configs = await studioPreferences();
  if (configs.some((config) => [true, 'true', '1'].includes(config.app?.single_instance))) {
    throw saved('The one-plate file is ready. Turn off Bambu Studio’s single-instance setting for automatic opening in a separate window.');
  }
  try {
    await run('/usr/bin/open', ['-n', '-a', app, file]);
  } catch {
    throw saved('The one-plate file is ready. macOS could not open it in Bambu Studio.');
  }
  for (let attempt = 0; attempt < 30; attempt++) {
    await wait(400);
    const configs = await studioPreferences();
    if (configs.some((config) => Object.values(config.recent_projects ?? {}).includes(file))) return;
  }
  throw saved('The one-plate file is ready. Bambu Studio did not confirm that it opened the project.');
}
