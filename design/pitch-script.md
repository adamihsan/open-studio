# Open Studio pitch script

Three minutes, nine slides. About 330 spoken words plus the demo clicks.
Lines in *italics* are stage directions, not for saying out loud.

## 1. Cover (0:00–0:10)

Hi, we're Open Studio. We're a launchpad for character tokens that actually come with the rights to the character.

## 2. The problem (0:10–0:30)

Here's the problem. If you hold a memecoin, you own a ticker. You don't own the character. You have no rights to it, and no say in what happens to it. And once it's launched, nothing is funding it.

## 3. The solution (0:30–0:55)

So we tie the character's IP to the token. The rights are held with us, or in a Cayman SPC, on behalf of the holders. And the holders decide how that IP gets used. That's why we call it an RWA. Every token is tied to a real piece of intellectual property, which is the character itself.

## 4. Launch and raise (0:55–1:15)

On the platform, a creator lists a character and sets the rights. Fans pledge to a raise. When the raise hits its target, that last pledge launches the token on Flap and opens the pool, all in one transaction. If it misses, everyone gets refunded.

## 5. Where the money goes (1:15–1:30)

Part of the money goes straight back into the character. Ten percent of the raise funds a content studio, ten percent funds missions, and every trade tops both up through a three percent tax.

## 6. Why it's different (1:30–1:55)

Two things make this different. First, the content studio. Launch fees and trading fees pay for AI inference, so creators and holders can keep making videos and images that travel on social. Second, quests. Creators set missions, and fans get paid to post and engage. Put together, it's a flywheel. More content means more attention, more attention means more holders, and more holders means more fees for content.

## 7. Live on BSC testnet (1:55–2:00)

It's live on BSC testnet right now, at openstudio.fans. Let me show you.

## 8. Try it out (2:00–2:45)

*Switch to https://openstudio.fans.*

This is the board. The ones marked live are trading, and the rest are still raising.

*Open Saguaro Sal.*

You can back any raise with test USD. Sal is nine hundred short of its target, so I'll put that in.

*Pledge 900. Wait for the transaction.*

And that one pledge just launched the token.

*Open Mochi, then the Gallery tab.*

This is a character that launched earlier. Everything in this gallery was paid for out of its own studio budget. Holders can pick up missions here too.

*Back to the slides.*

And you can launch your own character on it today.

## 9. What's next, and the team (2:45–3:00)

Where we go from here is treasury and governance. We want token holders deciding how each character's treasury is spent and how the IP gets used.

We're a team of two, and we're 2x VC-backed founders. Joe Kawai is an open source engineer, and Adam Ihsan is an ex-VC based in Singapore.

That's Open Studio. Thanks.

---

## If a judge asks

- **Is the IP structure live?** In the app today, the creator declares the rights and picks a licence, and a hash of that record goes on-chain. The SPC structure and holder decisions are what we're building towards.
- **What's live on testnet?** Launching through Flap's Portal, pledging, launch on target, trading with the 3% tax, AI image drops paid from the vault, fans prompting their own images, and the rights record on-chain.
- **What isn't tested yet?** Mission reward payouts, creator tax claims, and video drops. They're built and next in line.
- **How does it use Flap?** Our factory is a LauncherFactoryBase, each launcher is a LauncherBase created through `Portal.newLauncher`, the vault is a DirectLaunchVaultBase, and the 25% mission reserve sits in the Token Dock.
- **The protocol fee?** It's a deploy-time setting and can be zero.
- **Token supply?** One billion. 25% to the pool, 50% to backers at the opening pool price, 25% held as a mission reserve.

## Before you go on stage

- Have https://openstudio.fans open in another window with a testnet wallet connected, holding test USD and tBNB.
- The Sal pledge only works once. Check Sal is still below its target, and rehearse with a small pledge on a different raising character.
- If you'd rather not send a live transaction, skip the pledge and spend that time on Mochi's gallery.
- Don't show a mission payout, a creator tax claim, or a video drop as working.
