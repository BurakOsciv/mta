const { XMLParser } = require('fast-xml-parser');
const { escapeXml } = require('./utils');

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseAttributeValue: false,
  parseTagValue: false,
  trimValues: true
});

const MTA_CONFIG_KEYS = [
  'servername',
  'serverip',
  'serverport',
  'maxplayers',
  'httpserver',
  'httpport',
  'httpdownloadurl',
  'httpmaxconnectionsperclient',
  'httpdosthreshold',
  'http_dos_exclude',
  'ase',
  'donotbroadcastlan',
  'password',
  'bandwidth_reduction',
  'player_sync_interval',
  'lightweight_sync_interval',
  'fpslimit',
  'voice',
  'voice_samplerate',
  'voice_quality',
  'minclientversion',
  'minclientversion_auto_update',
  'recommended_client_version',
  'owner_email_address',
  'authfile',
  'acl',
  'logfile',
  'auth_serial_groups',
  'enable_diagnostic',
  'allow_gta3_img_mods',
  'disableac',
  'enablesd',
  'verifyclientsettings',
  'backup_path',
  'backup_interval',
  'backup_copies'
];

function toArray(val) {
  if (!val) return [];
  return Array.isArray(val) ? val : [val];
}

function parseMtaConfig(rawXml) {
  const result = {
    settings: {},
    resources: []
  };
  if (!rawXml || !rawXml.trim()) return result;

  let parsed;
  try {
    parsed = parser.parse(rawXml);
  } catch {
    return result;
  }

  const cfg = parsed.config || {};
  for (const key of MTA_CONFIG_KEYS) {
    if (cfg[key] !== undefined && typeof cfg[key] !== 'object') {
      result.settings[key] = String(cfg[key]);
    } else if (cfg[key] !== undefined && cfg[key]['#text'] !== undefined) {
      result.settings[key] = String(cfg[key]['#text']);
    } else {
      result.settings[key] = '';
    }
  }

  result.resources = toArray(cfg.resource).map((r) => ({
    src: r['@_src'] || '',
    startup: String(r['@_startup'] ?? '0') === '1',
    protected: String(r['@_protected'] ?? '0') === '1'
  })).filter((r) => r.src);

  return result;
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function updateMtaConfig(rawXml, updates = {}) {
  let xml = rawXml && rawXml.trim() ? rawXml : createDefaultMtaConfig({});

  // Split into alternating [nonComment, comment, nonComment, ...] segments so
  // tags mentioned inside <!-- ... --> (like "if <httpserver>1</httpserver>") are NEVER matched!
  const parts = xml.split(/(<!--[\s\S]*?-->)/g);

  for (const key of MTA_CONFIG_KEYS) {
    if (updates[key] === undefined) continue;
    const val = escapeXml(updates[key]);
    const tagRe = new RegExp(`(<${escapeRegex(key)}(?:\\s[^>]*)?>)([\\s\\S]*?)(<\\/${escapeRegex(key)}>)`, 'i');
    let replaced = false;

    for (let i = 0; i < parts.length; i += 2) {
      if (tagRe.test(parts[i])) {
        parts[i] = parts[i].replace(tagRe, `$1${val}$3`);
        replaced = true;
        break;
      }
    }

    if (!replaced) {
      let inserted = false;
      for (let i = parts.length - 1; i >= 0; i--) {
        if (i % 2 === 0 && /<\/config>/i.test(parts[i])) {
          parts[i] = parts[i].replace(/<\/config>/i, `    <${key}>${val}</${key}>\n</config>`);
          inserted = true;
          break;
        }
      }
      if (!inserted) {
        parts.push(`\n<${key}>${val}</${key}>`);
      }
    }
  }

  return parts.join('');
}

function setAutoStartResource(rawXml, resourceName, enabled, isProtected = false) {
  let xml = rawXml && rawXml.trim() ? rawXml : createDefaultMtaConfig({});
  const escapedAttr = escapeRegex(resourceName);
  const entryRe = new RegExp(`^[ \\t]*<resource\\b[^>]*\\bsrc="${escapedAttr}"[^>]*\\/>\\r?\\n?`, 'gm');
  const entryPairRe = new RegExp(`^[ \\t]*<resource\\b[^>]*\\bsrc="${escapedAttr}"[^>]*>[\\s\\S]*?<\\/resource>\\r?\\n?`, 'gm');

  xml = xml.replace(entryRe, '').replace(entryPairRe, '');

  if (enabled) {
    const line = `    <resource src="${escapeXml(resourceName)}" startup="1" protected="${isProtected ? '1' : '0'}" />\n`;
    if (/<\/config>/i.test(xml)) {
      xml = xml.replace(/<\/config>/i, `${line}</config>`);
    } else {
      xml += `\n${line}`;
    }
  }

  return xml;
}

function createDefaultMtaConfig({ serverPort = 22003, httpPort = 22005, maxPlayers = 32, serverName = 'MTA:SA Cloud Server' }) {
  return `<config>
    <servername>${escapeXml(serverName)}</servername>
    <owner_email_address></owner_email_address>
    <serverip>auto</serverip>
    <serverport>${Number(serverPort) || 22003}</serverport>
    <maxplayers>${Number(maxPlayers) || 32}</maxplayers>
    <httpserver>1</httpserver>
    <httpport>${Number(httpPort) || 22005}</httpport>
    <httpdownloadurl></httpdownloadurl>
    <httpmaxconnectionsperclient>5</httpmaxconnectionsperclient>
    <httpdosthreshold>20</httpdosthreshold>
    <http_dos_exclude></http_dos_exclude>
    <allow_gta3_img_mods>none</allow_gta3_img_mods>
    <disableac></disableac>
    <enablesd></enablesd>
    <minclientversion></minclientversion>
    <minclientversion_auto_update>1</minclientversion_auto_update>
    <recommended_client_version></recommended_client_version>
    <ase>1</ase>
    <donotbroadcastlan>0</donotbroadcastlan>
    <password></password>
    <bandwidth_reduction>medium</bandwidth_reduction>
    <player_sync_interval>100</player_sync_interval>
    <lightweight_sync_interval>1500</lightweight_sync_interval>
    <fpslimit>60</fpslimit>
    <voice>0</voice>
    <voice_samplerate>1</voice_samplerate>
    <voice_quality>4</voice_quality>
    <backup_path>backups</backup_path>
    <backup_interval>3</backup_interval>
    <backup_copies>5</backup_copies>
    <logfile>logs/server.log</logfile>
    <authfile>logs/server_auth.log</authfile>
    <acl>acl.xml</acl>
    <auth_serial_groups>Admin</auth_serial_groups>
    <verifyclientsettings>-1</verifyclientsettings>
    <resource src="admin" startup="1" protected="0" />
    <resource src="defaultstats" startup="1" protected="0" />
    <resource src="helpmanager" startup="1" protected="0" />
    <resource src="joinmanager" startup="1" protected="0" />
    <resource src="mapcycler" startup="1" protected="0" />
    <resource src="mapmanager" startup="1" protected="0" />
    <resource src="parachute" startup="1" protected="0" />
    <resource src="reload" startup="1" protected="0" />
    <resource src="resourcebrowser" startup="1" protected="1" />
    <resource src="resourcemanager" startup="1" protected="1" />
    <resource src="scoreboard" startup="1" protected="0" />
    <resource src="spawnmanager" startup="1" protected="0" />
    <resource src="webadmin" startup="1" protected="0" />
    <resource src="play" startup="1" protected="0" />
</config>
`;
}

function parseMetaXml(rawXml) {
  const info = {
    name: '',
    author: '',
    version: '',
    type: 'misc',
    description: '',
    scripts: 0,
    files: 0,
    maps: 0
  };
  if (!rawXml || !rawXml.trim()) return info;
  try {
    const parsed = parser.parse(rawXml);
    const meta = parsed.meta || {};
    const node = Array.isArray(meta.info) ? meta.info[0] : meta.info;
    if (node) {
      info.name = node['@_name'] || '';
      info.author = node['@_author'] || '';
      info.version = node['@_version'] || '';
      info.type = node['@_type'] || 'misc';
      info.description = node['@_description'] || '';
    }
    info.scripts = toArray(meta.script).length;
    info.files = toArray(meta.file).length;
    info.maps = toArray(meta.map).length;
  } catch {
    // ignore malformed meta.xml
  }
  return info;
}

function parseAclGroups(rawXml) {
  if (!rawXml || !rawXml.trim()) return [];
  try {
    const parsed = parser.parse(rawXml);
    const acl = parsed.acl || {};
    return toArray(acl.group).map((g) => ({
      name: g['@_name'] || '',
      acls: toArray(g.acl).map((a) => a['@_name']).filter(Boolean),
      objects: toArray(g.object).map((o) => o['@_name']).filter(Boolean)
    })).filter((g) => g.name);
  } catch {
    return [];
  }
}

function addAclObject(rawXml, groupName, objectName) {
  const groupEsc = escapeRegex(groupName);
  const objEsc = escapeXml(objectName);
  const blockRe = new RegExp(`(<group\\b[^>]*\\bname="${groupEsc}"[^>]*>)([\\s\\S]*?)(<\\/group>)`, 'i');
  if (!blockRe.test(rawXml)) {
    throw new Error(`ACL group "${groupName}" not found.`);
  }
  return rawXml.replace(blockRe, (full, open, body, close) => {
    const existsRe = new RegExp(`<object\\b[^>]*\\bname="${escapeRegex(objectName)}"`, 'i');
    if (existsRe.test(body)) return full;
    const sep = body.endsWith('\n') ? '' : '\n';
    return `${open}${body}${sep}        <object name="${objEsc}"></object>\n    ${close}`;
  });
}

function removeAclObject(rawXml, groupName, objectName) {
  const groupEsc = escapeRegex(groupName);
  const objEsc = escapeRegex(objectName);
  const blockRe = new RegExp(`(<group\\b[^>]*\\bname="${groupEsc}"[^>]*>)([\\s\\S]*?)(<\\/group>)`, 'i');
  if (!blockRe.test(rawXml)) return rawXml;
  return rawXml.replace(blockRe, (full, open, body, close) => {
    const entryRe = new RegExp(`^[ \\t]*<object\\b[^>]*\\bname="${objEsc}"[^>]*(?:\\/>|><\\/object>)\\r?\\n?`, 'gm');
    return `${open}${body.replace(entryRe, '')}${close}`;
  });
}

module.exports = {
  MTA_CONFIG_KEYS,
  parseMtaConfig,
  updateMtaConfig,
  setAutoStartResource,
  createDefaultMtaConfig,
  parseMetaXml,
  parseAclGroups,
  addAclObject,
  removeAclObject
};
