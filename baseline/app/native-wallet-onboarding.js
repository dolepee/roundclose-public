'use strict';

(() => {
  const form = document.querySelector('#organizer-worksheet');
  const panel = form?.querySelector('[data-native-wallet-setup]');
  if (!panel) return;
  const button = panel.querySelector('button');
  const status = panel.querySelector('[role=status]');
  const sponsor = form.elements.sponsor;
  const asset = form.elements.asset;
  const nativeAsset = panel.dataset.nativeAsset;
  const passphrase = panel.dataset.testnetPassphrase;
  let busy = false;
  let usedWallet = false;

  const publicAccount = value => typeof value === 'string' && /^G[A-Z2-7]{55}$/.test(value);
  const exactTestnet = result => !result?.error && result?.network === 'TESTNET' && result.networkPassphrase === passphrase;
  const show = text => { status.textContent = text; };
  const fail = message => { throw new Error(message); };
  async function call(wallet, method, limit) {
    let timeout;
    try {
      return await Promise.race([
        Promise.resolve().then(() => wallet[method]()),
        new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('Wallet did not respond.')), limit); }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  }

  button.addEventListener('click', async () => {
    if (busy) return;
    if (asset.value.trim() && asset.value.trim() !== nativeAsset) {
      show('This worksheet already uses a different test asset. Start a new native XLM worksheet to use the wallet helper.');
      return;
    }
    let outcome = '';
    busy = true;
    button.disabled = true;
    panel.setAttribute('aria-busy', 'true');
    show('Checking Varial and Stellar Testnet…');
    try {
      const wallet = window.freighterApi;
      if (['isConnected','getNetwork','requestAccess','getAddress'].some(method => typeof wallet?.[method] !== 'function'))
        fail('Varial is not available in this browser. Enter the organizer public address manually instead.');
      const connected = await call(wallet, 'isConnected', 4000);
      if (connected?.error || connected?.isConnected !== true)
        fail('Varial is not available in this browser. Enter the organizer public address manually instead.');
      if (!exactTestnet(await call(wallet, 'getNetwork', 5000)))
        fail('Switch Varial to Stellar Testnet and try again. RoundClose did not request access to an address.');
      const approved = await call(wallet, 'requestAccess', 45000);
      if (approved?.error === undefined && !publicAccount(approved?.address))
        fail('Varial did not return a public Stellar account. No organizer was entered.');
      if (approved?.error)
        fail('Wallet access was not granted. You can retry or enter the public address manually.');
      const active = await call(wallet, 'getAddress', 5000);
      if (active?.error || !publicAccount(active?.address) || active.address !== approved.address ||
          !exactTestnet(await call(wallet, 'getNetwork', 5000)))
        fail('Varial changed account or network during setup. No organizer was entered. Check the active Testnet account and try again.');
      if (asset.value.trim() && asset.value.trim() !== nativeAsset)
        fail('The worksheet asset changed. The original asset and organizer fields were kept.');
      if (sponsor.value.trim() && sponsor.value.trim() !== active.address)
        fail('The active Varial account does not match this draft’s organizer. The organizer field was not changed.');
      sponsor.value = active.address;
      asset.value = nativeAsset;
      usedWallet = true;
      outcome = 'Varial’s selected account was entered as the organizer, with native test XLM. Wallet ownership, activation and balance have not been verified. Nothing was signed or sent.';
    } catch (error) {
      // Wallet/provider error bodies are untrusted and never surfaced.
      const known = new Set([
        'Varial is not available in this browser. Enter the organizer public address manually instead.',
        'Switch Varial to Stellar Testnet and try again. RoundClose did not request access to an address.',
        'Varial did not return a public Stellar account. No organizer was entered.',
        'Wallet access was not granted. You can retry or enter the public address manually.',
        'Varial changed account or network during setup. No organizer was entered. Check the active Testnet account and try again.',
        'The worksheet asset changed. The original asset and organizer fields were kept.',
        'The active Varial account does not match this draft’s organizer. The organizer field was not changed.',
      ]);
      outcome = known.has(error?.message) ? error.message : 'Varial could not finish the account check. Try again or enter the organizer public address manually.';
    } finally {
      busy = false;
      panel.removeAttribute('aria-busy');
      button.disabled = false;
      show(outcome);
    }
  });
  for (const field of [sponsor, asset]) field.addEventListener('input', () => {
    if (!usedWallet || busy) return;
    usedWallet = false;
    show('Worksheet fields changed. Check the current Testnet account again before using it.');
  });
  button.disabled = false;
})();
