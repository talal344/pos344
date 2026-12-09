function httpsUrl(value, name) {
  const url = URL.parse(value ?? '');
  if (url?.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error(`${name} must be an HTTPS URL without credentials, a query, or a fragment.`);
  }
  return url.href;
}

export function windowsConfig(args, env) {
  if (args.length && (args.length !== 1 || args[0] !== '--signed')) {
    throw new Error('Usage: pnpm --filter @pos-pro/desktop package:win [--signed]');
  }
  const signed = args[0] === '--signed';
  const authKey = env.VITE_SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_ANON_KEY;
  if ((authKey || signed) && !authKey?.startsWith('sb_publishable_')) {
    let role;
    try { role = JSON.parse(Buffer.from(authKey?.split('.')[1] ?? '', 'base64url')).role; } catch { /* Invalid public key. */ }
    if (role !== 'anon') throw new Error('Supply a Supabase publishable key or a legacy anon key for the renderer.');
  }
  const config = {
    appId: signed ? 'com.pospro.desktop' : 'com.pospro.desktop.preview',
    artifactName: signed ? 'POS-Pro-${version}-Windows-${arch}-Setup.${ext}' : 'POS-Pro-Preview-${version}-Windows-${arch}-Setup.${ext}',
    forceCodeSigning: signed,
    npmRebuild: false,
    asar: true,
    nsis: {
      oneClick: true,
      perMachine: false,
      runAfterFinish: false,
      deleteAppDataOnUninstall: false,
    },
    win: signed ? {} : { signExecutable: false, signAndEditExecutable: false },
    publish: null,
  };
  if (!signed) return { config, release: null, productName: 'POS Pro Preview' };

  const url = httpsUrl(env.POS_WINDOWS_UPDATE_URL, 'POS_WINDOWS_UPDATE_URL');
  const publisher = env.POS_WINDOWS_PUBLISHER?.trim();
  if (!publisher || !publisher.includes('=')) throw new Error('POS_WINDOWS_PUBLISHER must contain the signing certificate’s full Subject.');
  httpsUrl(env.VITE_API_URL, 'VITE_API_URL');
  httpsUrl(env.VITE_SUPABASE_URL, 'VITE_SUPABASE_URL');
  config.win.signtoolOptions = { publisherName: publisher, signingHashAlgorithms: ['sha256'] };
  config.publish = { provider: 'generic', url };
  return { config, release: { url, publisher }, productName: 'POS Pro' };
}
