import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const fixture=path.resolve(path.dirname(fileURLToPath(import.meta.url)),
  "../../docs/handbuch/demo/fixtures/00-setup.json");

async function openDemo(page,{assist=false,defense=false,own="away",target=false,phase=false}={}){
  await page.goto("/");
 await page.locator('[data-tab="setup"]').click();
  const source=JSON.parse(await readFile(fixture,"utf8"));
  source.shotCapture={...source.shotCapture,assist,defense,target,phase};
  source.ownTeam=own;
  await page.locator("#continueGameInput").setInputFiles({
    name:"demo_schuss.json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify(source))
  });
  await expect(page.locator("#modeSelect")).toHaveValue("live");
  return source;
}
async function configureOrder(page,order){
  await page.locator('[data-tab="setup"]').click();
  const capturePanel=page.locator("#shotAttackerOrder").locator("xpath=ancestor::details[1]");
  if(!await capturePanel.evaluate(el=>el.open))await capturePanel.locator("summary").click();
  await page.locator("#shotAttackerOrder").selectOption(order);
  await expect(page.locator("#shotAttackerOrder")).toHaveValue(order);
  await page.locator('[data-tab="match"]').click();
}
async function startShot(page,team="away"){
  await page.locator("#"+team+"Poss").click();
  await page.locator('[data-flow="shot"]').click();
}
async function selectGoalDetails(page){
  await page.locator('#locationList [data-court-label="K"] text').click();
  await page.locator('#shotResultList [data-result="goal"]').click();
  // "Kein Assist" is preselected, so choosing the outcome completes the page.
}
async function pickJersey(page,host,number){
  const picker=page.locator(host);
  if(await picker.locator(".fast-picker-phone").isVisible()){
    for(const digit of String(number))
      await picker.locator(".fast-picker-key").filter({hasText:new RegExp("^"+digit+"$")}).click();
  }
  await picker.locator('.fast-player-tile[data-jersey-number="'+number+'"]').click();
}
async function latestEvent(page){
  return page.evaluate(()=>{
    const raw=localStorage.getItem("handballSpielanalyse.session");
    return JSON.parse(raw).state.events.at(-1);
  });
}

test("new manual games default to shooter-last with compact labels",async({page})=>{
  await page.goto("/");
  await page.locator('[data-tab="setup"]').click();
  await page.locator("#newGame").click();
  await page.locator("#newGameManual").click();
  await expect(page.locator("#shotAttackerOrder")).toHaveValue("last");
  await expect(page.locator('label[for="shotAttackerOrder"]')).toContainText("Schütze wählen");
  await expect(page.locator('#shotAttackerOrder option[value="last"]')).toHaveText("Zuletzt (Standard)");
  await expect(page.locator('#shotAttackerOrder option[value="first"]')).toHaveText("Zuerst");
  await page.locator('[data-tab="match"]').click();
  await startShot(page,"away");
  await expect(page.locator("#locationStep")).toBeVisible();
  await expect(page.locator("#playerStep")).toBeHidden();
});

test("shot: scorer-last waits for hall speaker while preserving original event stamp and scoring",async({page})=>{
  const original=await openDemo(page);
  await configureOrder(page,"last");
  await startShot(page,"away");
  await expect(page.locator("#locationStep")).toBeVisible();
  await expect(page.locator("#playerStep")).toBeHidden();
  await selectGoalDetails(page);
  await expect(page.locator("#playerStep")).toBeVisible();
  await expect(page.locator("#playerStep h2")).toHaveText("Schütze wählen");
  await expect(page.locator("#eventCount")).toHaveText("0 Ereignisse");
  await expect(page.locator("#flowBack")).toBeEnabled();
  await page.locator("#flowBack").click();
  await expect(page.locator("#locationStep")).toBeVisible();
  await page.locator("#flowNext").click();
  await expect(page.locator("#playerStep")).toBeVisible();
  const shooter=original.away.players.find(p=>p.nr===7);
  await pickJersey(page,"#playerList",7);
  await expect(page.locator("#idleStep")).toBeVisible();
  await expect(page.locator("#eventCount")).toHaveText("1 Ereignisse");
  const e=await latestEvent(page);
  expect(e).toMatchObject({type:"goal",team:"away",pId:shooter.id,pNr:7,z:"K",scoreA:1,scoreChanged:true});
  expect(e.realTime).toBeDefined();
  expect(e.time).toBeDefined();
  expect(e.endedPossessionOf).toBe("away");
  await page.reload();
  await page.locator('[data-tab="setup"]').click();
  const panel=page.locator("#shotAttackerOrder").locator("xpath=ancestor::details[1]");
  if(!await panel.evaluate(el=>el.open))await panel.locator("summary").click();
  await expect(page.locator("#shotAttackerOrder")).toHaveValue("last");
});

test("shot: legacy game without stored order keeps shooter-first flow",async({page})=>{
  const original=await openDemo(page);
  await startShot(page,"away");
  await expect(page.locator("#playerStep")).toBeVisible();
  await expect(page.locator("#locationStep")).toBeHidden();
  await pickJersey(page,"#playerList",7);
  await expect(page.locator("#locationStep")).toBeVisible();
  await selectGoalDetails(page);
  await expect(page.locator("#idleStep")).toBeVisible();
  const e=await latestEvent(page);
  expect(e).toMatchObject({type:"goal",team:"away",pId:original.away.players.find(p=>p.nr===7).id,scoreA:1,z:"K"});
});

test("shot: scorer-last accepts unknown shooter and still commits exactly once",async({page})=>{
  await openDemo(page);
  await configureOrder(page,"last");
  await startShot(page,"away");
  await selectGoalDetails(page);
  await expect(page.locator("#playerStep")).toBeVisible();
  await page.locator("#playerList .unknown-option").click();
  await expect(page.locator("#idleStep")).toBeVisible();
  const events=await page.evaluate(()=>JSON.parse(localStorage.getItem("handballSpielanalyse.session")).state.events);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({type:"goal",pId:null,pName:"Unbekannt",team:"away",scoreA:1});
});

test("shot: scorer-last preserves the opponent defensive assignment before selecting shooter",async({page})=>{
  const original=await openDemo(page,{defense:true});
  await configureOrder(page,"last");
  await startShot(page,"home");
  await expect(page.locator("#locationStep")).toBeVisible();
  await page.locator('#locationList [data-court-label="K"] text').click();
  await page.locator('#shotResultList [data-result="goal"]').click();
  await expect(page.locator("#tagsStep")).toBeVisible();
  const ownDefender=original.away.players.find(p=>p.nr===7);
  await page.locator("#tagList .option").filter({hasText:"Spieler 17"}).click();
  await expect(page.locator("#playerStep")).toBeVisible();
  const shooter=original.home.players.find(p=>p.nr===4);
  await pickJersey(page,"#playerList",4);
  const e=await latestEvent(page);
  expect(e).toMatchObject({type:"goal",team:"home",pId:shooter.id,scoreH:1});
  expect(e.playerTags).toEqual(expect.arrayContaining([expect.objectContaining({pId:ownDefender.id})]));
});


test("own shot never asks for a defender (Kronshagen away, scorer last)",async({page})=>{
  const original=await openDemo(page,{defense:true});
  await configureOrder(page,"last");
  await startShot(page,"away");
  await selectGoalDetails(page);
  await expect(page.locator("#tagsStep")).toBeHidden();
  await expect(page.locator("#playerStep")).toBeVisible();
  await pickJersey(page,"#playerList",7);
  await expect(page.locator("#idleStep")).toBeVisible();
  const event=await latestEvent(page);
  expect(event).toMatchObject({type:"goal",team:"away",scoreA:1,
    pId:original.away.players.find(p=>p.nr===7).id});
  expect(event.playerTags).toEqual([]);
});

test("own shot skips defender assignment with Kronshagen at home",async({page})=>{
  const original=await openDemo(page,{defense:true,own:"home"});
  await configureOrder(page,"last");
  await startShot(page,"home");
  await selectGoalDetails(page);
  await expect(page.locator("#tagsStep")).toBeHidden();
  await expect(page.locator("#playerStep")).toBeVisible();
  await pickJersey(page,"#playerList",4);
  const event=await latestEvent(page);
  expect(event).toMatchObject({type:"goal",team:"home",scoreH:1,
    pId:original.home.players.find(p=>p.nr===4).id});
  expect(event.playerTags).toEqual([]);
});

test("opponent shot still requests our defender when Kronshagen plays at home",async({page})=>{
  const original=await openDemo(page,{defense:true,own:"home"});
  await configureOrder(page,"last");
  await startShot(page,"away");
  await selectGoalDetails(page);
  await expect(page.locator("#tagsStep")).toBeVisible();
  await page.locator("#tagList .option").filter({hasText:"Spieler 02"}).click();
  await expect(page.locator("#playerStep")).toBeVisible();
  await pickJersey(page,"#playerList",7);
  const event=await latestEvent(page);
  expect(event).toMatchObject({type:"goal",team:"away",scoreA:1});
  expect(event.playerTags).toEqual(expect.arrayContaining([
    expect.objectContaining({pId:original.home.players.find(p=>p.nr===4).id})
  ]));
});

test("shot: assist picker follows shooter and excludes the shooter himself",async({page})=>{
  const original=await openDemo(page,{assist:true});
  await configureOrder(page,"last");
  await startShot(page,"away");
  await page.locator('#locationList [data-court-label="K"] text').click();
  await page.locator('#shotResultList [data-result="goal"]').click();
  await expect(page.locator("#playerStep")).toBeVisible();
  await expect(page.locator("#assistStep")).toBeHidden();
  await pickJersey(page,"#playerList",7);
  await expect(page.locator("#assistStep")).toBeVisible();
  await expect(page.locator('#assistList .fast-player-tile[data-jersey-number="7"]')).toHaveCount(0);
  await expect(page.locator("#eventCount")).toHaveText("0 Ereignisse");
  await pickJersey(page,"#assistList",10);
  await expect(page.locator("#idleStep")).toBeVisible();
  const e=await latestEvent(page);
  expect(e).toMatchObject({
    type:"goal",
    pId:original.away.players.find(p=>p.nr===7).id,
    assistPId:original.away.players.find(p=>p.nr===10).id,
    scoreA:1
  });
});

test("shot with optional assist enabled asks for shooter then for optional assist",async({page})=>{
  const source=await openDemo(page,{assist:true});
  await configureOrder(page,"last");
  await startShot(page,"away");
  await expect(page.locator("#locationStep")).toBeVisible();
  await page.locator('#locationList [data-court-label="K"] text').click();
  await expect(page.locator("#shotFieldAssist")).toBeHidden();
  await page.locator('#shotResultList [data-result="goal"]').click();
  await expect(page.locator("#playerStep")).toBeVisible();
  await expect(page.locator("#assistStep")).toBeHidden();
  await expect(page.locator("#eventCount")).toHaveText("0 Ereignisse");
  await pickJersey(page,"#playerList",7);
  await expect(page.locator("#assistStep")).toBeVisible();
  await expect(page.locator("#assistList").getByRole("button",{name:"Kein Assist"})).toBeVisible();
  await expect(page.locator("#eventCount")).toHaveText("0 Ereignisse");
  await page.locator("#assistList").getByRole("button",{name:"Kein Assist"}).click();
  await expect(page.locator("#idleStep")).toBeVisible();
  const event=await latestEvent(page);
  expect(event).toMatchObject({type:"goal",team:"away",pId:source.away.players.find(p=>p.nr===7).id,scoreA:1});
  expect(event).not.toHaveProperty("assistPId");
});

test("shot with shooter-first defers assist until after details and result",async({page})=>{
  const source=await openDemo(page,{assist:true});
  await configureOrder(page,"first");
  await startShot(page,"away");
  await expect(page.locator("#playerStep")).toBeVisible();
  await pickJersey(page,"#playerList",7);
  await expect(page.locator("#locationStep")).toBeVisible();
  await expect(page.locator("#assistStep")).toBeHidden();
  await page.locator('#locationList [data-court-label="K"] text').click();
  await page.locator('#shotResultList [data-result="goal"]').click();
  await expect(page.locator("#assistStep")).toBeVisible();
  await expect(page.locator("#eventCount")).toHaveText("0 Ereignisse");
  await pickJersey(page,"#assistList",10);
  const event=await latestEvent(page);
  expect(event).toMatchObject({
    type:"goal",pId:source.away.players.find(p=>p.nr===7).id,
    assistPId:source.away.players.find(p=>p.nr===10).id
  });
});

test("shot: back from assist returns to shooter when shooter-last",async({page,isMobile})=>{
  await openDemo(page,{assist:true});
  await configureOrder(page,"last");
  await startShot(page,"away");
  await page.locator('#locationList [data-court-label="K"] text').click();
  await page.locator('#shotResultList [data-result="goal"]').click();
  await pickJersey(page,"#playerList",7);
  await expect(page.locator("#assistStep")).toBeVisible();
  await page.locator("#flowBack").click();
  await expect(page.locator("#playerStep")).toBeVisible();
  // A second jersey number must start with a fresh keypad on smartphones.
  if(isMobile)await expect(page.locator("#playerList .fast-picker-digits")).toHaveText("–");
  await pickJersey(page,"#playerList",10);
  await expect(page.locator("#assistStep")).toBeVisible();
  await expect(page.locator('#assistList .fast-player-tile[data-jersey-number="10"]')).toHaveCount(0);
  await page.locator("#assistList").getByRole("button",{name:"Kein Assist"}).click();
  await expect(page.locator("#idleStep")).toBeVisible();
});

test("shot progresses across configured pages and automatically asks for shooter after parade",async({page})=>{
  const source=await openDemo(page,{target:true,phase:true,assist:true,defense:false});
  await configureOrder(page,"last");
  await startShot(page,"away");
  await expect(page.locator("#locationStep")).toBeVisible();
  await page.locator('#locationList [data-court-label="K"] text').click();
  await expect(page.locator("#locationStep")).toBeVisible();
  await page.locator('#targetList [data-target="OL"]').click();
  await expect(page.locator("#phaseStep")).toBeVisible();
  await expect(page.locator('#shotResultList [data-result="save"]')).toBeVisible();
  await expect(page.locator("#assistStep")).toBeHidden();
  await page.locator('#shotResultList [data-result="save"]').click();
  await expect(page.locator("#playerStep")).toBeVisible();
  await pickJersey(page,"#playerList",7);
  const event=await latestEvent(page);
  expect(event).toMatchObject({type:"save",throwerId:source.away.players.find(p=>p.nr===7).id,z:"K",gz:"OL"});
  await expect(page.locator("#eventCount")).toHaveText("1 Ereignisse");
});

test("shot: technical errors still select offender first when scorer-last is enabled",async({page})=>{
  await openDemo(page);
  await configureOrder(page,"last");
  await page.locator("#awayPoss").click();
  await page.locator('[data-flow="error"]').click();
  await expect(page.locator("#playerStep")).toBeVisible();
  await page.locator("#playerList .unknown-option").click();
  await expect(page.locator("#errorStep")).toBeVisible();
});


test("miss outside the goal skips result confirmation and immediately opens shooter selection",async({page})=>{
  const original=await openDemo(page,{target:true,phase:true});
  await configureOrder(page,"last");
  for(const [code,selector] of [["ML",".goal-left"],["MR",".goal-right"],["OTM",".goal-over"]]){
    await startShot(page,"away");
    await expect(page.locator("#locationStep")).toBeVisible();
    await page.locator('#locationList [data-court-label="K"] text').click();
    await page.locator("#targetList "+selector).click();
    await expect(page.locator("#playerStep")).toBeVisible();
    await expect(page.locator("#phaseStep")).toBeHidden();
    await expect(page.locator("#missResultHint")).toBeHidden();
    await pickJersey(page,"#playerList",7);
    await expect(page.locator("#idleStep")).toBeVisible();
    const event=await latestEvent(page);
    expect(event).toMatchObject({
      type:"miss",team:"away",pId:original.away.players.find(p=>p.nr===7).id,
      z:"K",gz:code,scoreChanged:false
    });
  }
  await expect(page.locator("#eventCount")).toHaveText("3 Ereignisse");
});

test("miss target can be revised after backing out of the shooter picker",async({page})=>{
  await openDemo(page,{target:true,phase:true});
  await configureOrder(page,"last");
  await startShot(page,"away");
  await page.locator('#locationList [data-court-label="K"] text').click();
  await page.locator("#targetList .goal-left").click();
  await expect(page.locator("#playerStep")).toBeVisible();
  await page.locator("#flowBack").click();
  await expect(page.locator("#locationStep")).toBeVisible();
  await page.locator('#targetList button[data-target="OL"]').click();
  await expect(page.locator("#phaseStep")).toBeVisible();
  await page.locator('#shotResultList [data-result="goal"]').click();
  await expect(page.locator("#playerStep")).toBeVisible();
  await pickJersey(page,"#playerList",7);
  expect(await latestEvent(page)).toMatchObject({type:"goal",gz:"OL",scoreChanged:true});
});

test("miss target with shooter-first saves immediately without a second result dialog",async({page})=>{
  const original=await openDemo(page,{target:true,phase:true});
  await configureOrder(page,"first");
  await startShot(page,"away");
  await expect(page.locator("#playerStep")).toBeVisible();
  await pickJersey(page,"#playerList",7);
  await expect(page.locator("#locationStep")).toBeVisible();
  await page.locator('#locationList [data-court-label="K"] text').click();
  await page.locator("#targetList .goal-right").click();
  await expect(page.locator("#phaseStep")).toBeHidden();
  await expect(page.locator("#idleStep")).toBeVisible();
  expect(await latestEvent(page)).toMatchObject({
    type:"miss",team:"away",pId:original.away.players.find(p=>p.nr===7).id,gz:"MR"
  });
});


test("seven-meter quick flow commits only after the result and stamps the shot outcome with zero configured offset",async({page})=>{
  await page.addInitScript(()=>localStorage.setItem("handballSpielanalyse.liveEventOffset","0"));
  const source=await openDemo(page,{assist:true,defense:true,target:true,phase:true});
  await configureOrder(page,"last");
  await page.locator("#videoToggle").click();
  await page.locator("#runBtn").click();
  await page.locator("#awayPoss").click();
  await page.locator('[data-flow="7m"]').click();
  await expect(page.locator("#playerStep")).toBeVisible();
  await expect(page.locator("#locationStep")).toBeHidden();
  await expect(page.locator("#sevenMeterStep")).toBeHidden();
  await expect(page.locator("#runBtn")).toContainText("STOPPEN");
  await pickJersey(page,"#playerList",7);
  await expect(page.locator("#sevenMeterStep")).toBeVisible();
  await expect(page.locator("#eventCount")).toHaveText("0 Ereignisse");
  await page.locator("#gameTimeInput").fill("01:05");
  await page.locator("#gameTimeForm button[type=submit]").click();
  await page.locator('[data-seven-meter-result="goal"]').click();
  await expect(page.locator("#idleStep")).toBeVisible();
  await expect(page.locator("#runBtn")).toContainText("STOPPEN");
  const event=await latestEvent(page);
  expect(event).toMatchObject({
    type:"goal",team:"away",z:"7M",is7:true,
    pId:source.away.players.find(p=>p.nr===7).id,
    attackPhase:"7-Meter",scoreA:1,scoreChanged:true,
    endedPossessionOf:"away"
  });
  expect(event.time).toBeGreaterThanOrEqual(65);
  expect(event.time).toBeLessThan(95);
  expect(event.displayTime).toMatch(/^01:/);
  expect(event.realTime).toBeGreaterThanOrEqual(0);
  const events=await page.evaluate(()=>JSON.parse(localStorage.getItem("handballSpielanalyse.session")).state.events);
  expect(events).toHaveLength(1);
});

test("seven-meter parade credits the keeper, attributes the shooter, and has an is7 flag",async({page})=>{
  const source=await openDemo(page);
  await page.locator("#awayPoss").click();
  await page.locator('[data-flow="7m"]').click();
  await pickJersey(page,"#playerList",7);
  await expect(page.locator("#sevenMeterStep")).toBeVisible();
  await page.locator('[data-seven-meter-result="save"]').click();
  await expect(page.locator("#idleStep")).toBeVisible();
  const event=await latestEvent(page);
  expect(event).toMatchObject({
    type:"save",team:"home",z:"7M",is7:true,endedPossessionOf:"away",
    pId:source.home.players.find(p=>p.nr===1).id,
    throwerId:source.away.players.find(p=>p.nr===7).id,
    scoreChanged:false
  });
});

test("seven-meter hides the goal widget and records no target when disabled",async({page})=>{
  await openDemo(page,{target:false});
  await page.locator("#awayPoss").click();
  await page.locator('[data-flow="7m"]').click();
  await pickJersey(page,"#playerList",7);
  await expect(page.locator("#sevenMeterStep")).toBeVisible();
  await expect(page.locator("#sevenMeterStep .seven-meter-target")).toBeHidden();
  await expect(page.locator("#sevenMeterOutcomes")).toBeVisible();
  await page.locator('[data-seven-meter-result="goal"]').click();
  expect(await latestEvent(page)).toMatchObject({type:"goal",z:"7M",is7:true,gz:null});
});

test("seven-meter reuses the regular goal map when target capture is enabled",async({page})=>{
  await openDemo(page,{target:true});
  await page.locator("#awayPoss").click();
  await page.locator('[data-flow="7m"]').click();
  await pickJersey(page,"#playerList",7);
  const panel=page.locator("#sevenMeterStep .seven-meter-target");
  await expect(panel).toBeVisible();
  await expect(panel.locator("summary")).toHaveText("Wurfziel");
  await expect(page.locator("#sevenMeterStep .seven-meter-result-section h3")).toHaveText("Wurfausgang");
  const targetBeforeOutcome=await page.locator("#sevenMeterStep").evaluate(step=>{
    const target=step.querySelector(".seven-meter-target");
    const outcome=step.querySelector(".seven-meter-result-section");
    return Boolean(target&&outcome&&
      (target.compareDocumentPosition(outcome)&Node.DOCUMENT_POSITION_FOLLOWING)&&
      target.getBoundingClientRect().bottom<=outcome.getBoundingClientRect().top);
  });
  expect(targetBeforeOutcome).toBe(true);
  await expect(page.locator("#sevenMeterTargetList .goal-map")).toHaveCount(1);
  await expect(page.locator("#targetList .goal-map")).toHaveCount(1);
  await expect(panel).toHaveAttribute("open", "");
  await expect(page.locator("#sevenMeterTargetList .goal-inner [data-target]")).toHaveCount(9);
  await page.locator('#sevenMeterTargetList [data-target="OL"]').click();
  await expect(page.locator('#sevenMeterTargetList [data-target="OL"]')).toHaveClass(/selected/);
  await expect(page.locator("#eventCount")).toHaveText("0 Ereignisse");
  await page.locator('[data-seven-meter-result="goal"]').click();
  expect(await latestEvent(page)).toMatchObject({type:"goal",z:"7M",is7:true,gz:"OL",scoreChanged:true});
});

test("seven-meter parade records selected target and goalkeeper",async({page})=>{
  const source=await openDemo(page,{target:true});
  await page.locator("#awayPoss").click();
  await page.locator('[data-flow="7m"]').click();
  await pickJersey(page,"#playerList",7);
  await page.locator('#sevenMeterTargetList [data-target="MM"]').click();
  await page.locator('[data-seven-meter-result="save"]').click();
  expect(await latestEvent(page)).toMatchObject({
    type:"save",z:"7M",is7:true,gz:"MM",scoreChanged:false,
    team:"home",pId:source.home.players.find(p=>p.nr===1).id,
    throwerId:source.away.players.find(p=>p.nr===7).id
  });
});

test("seven-meter target can be deselected without an outcome timestamp",async({page})=>{
  await openDemo(page,{target:true});
  await page.locator("#awayPoss").click();
  await page.locator('[data-flow="7m"]').click();
  await pickJersey(page,"#playerList",7);
  await expect(page.locator(".seven-meter-target")).toHaveAttribute("open", "");
  const button=page.locator('#sevenMeterTargetList [data-target="UM"]');
  await button.click();
  await expect(button).toHaveClass(/selected/);
  await button.click();
  await expect(button).not.toHaveClass(/selected/);
  await expect(page.locator("#eventCount")).toHaveText("0 Ereignisse");
  await page.locator('[data-seven-meter-result="goal"]').click();
  expect(await latestEvent(page)).toMatchObject({type:"goal",z:"7M",is7:true,gz:null});
});

test("seven-meter miss with optional outside target never records a goal",async({page})=>{
  const source=await openDemo(page,{target:true});
  await page.locator("#awayPoss").click();
  await page.locator('[data-flow="7m"]').click();
  await pickJersey(page,"#playerList",7);
  await expect(page.locator(".seven-meter-target")).toHaveAttribute("open", "");
  await page.locator('#sevenMeterTargetList [data-target="ML"]').click();
  await page.locator('[data-seven-meter-result="goal"]').click();
  await expect(page.locator("#eventCount")).toHaveText("0 Ereignisse");
  await expect(page.locator("#sevenMeterStep")).toBeVisible();
  await page.locator('[data-seven-meter-result="miss"]').click();
  expect(await latestEvent(page)).toMatchObject({
    type:"miss",team:"away",pId:source.away.players.find(p=>p.nr===7).id,
    z:"7M",is7:true,gz:"ML",scoreChanged:false
  });
});

test("choosing 7m inside an already started regular shot uses the outcome timestamp minus the default live offset",async({page})=>{
  const source=await openDemo(page,{target:true,phase:true});
  await configureOrder(page,"last");
  await startShot(page,"away");
  await expect(page.locator("#locationStep")).toBeVisible();
  await page.locator('#locationList button[data-zone="7M"]').click();
  await expect(page.locator("#playerStep")).toBeVisible();
  await pickJersey(page,"#playerList",7);
  await expect(page.locator("#sevenMeterStep")).toBeVisible();
  await page.locator("#gameTimeInput").fill("02:10");
  await page.locator("#gameTimeForm button[type=submit]").click();
  await page.locator('[data-seven-meter-result="goal"]').click();
  const event=await latestEvent(page);
  expect(event).toMatchObject({
    type:"goal",z:"7M",is7:true,pId:source.away.players.find(p=>p.nr===7).id
  });
  // Live Scouting subtracts the default reaction-time offset of 3 seconds.
  expect(event.time).toBe(127);
  expect(event.displayTime).toBe("02:07");
});

test("seven-meter back and cancel navigate without recording events or changing shooter-last default",async({page})=>{
  await openDemo(page);
  await configureOrder(page,"last");
  await page.locator("#awayPoss").click();
  await page.locator('[data-flow="7m"]').click();
  await expect(page.locator("#playerStep")).toBeVisible();
  await pickJersey(page,"#playerList",7);
  await expect(page.locator("#sevenMeterStep")).toBeVisible();
  await page.locator("#flowBack").click();
  await expect(page.locator("#playerStep")).toBeVisible();
  await page.locator("#flowBack").click();
  await expect(page.locator("#idleStep")).toBeVisible();
  await expect(page.locator("#eventCount")).toHaveText("0 Ereignisse");

  await startShot(page,"away");
  await expect(page.locator("#locationStep")).toBeVisible();
  await page.locator('#locationList button[data-zone="7M"]').click();
  await expect(page.locator("#playerStep")).toBeVisible();
  await page.locator("#flowBack").click();
  await expect(page.locator("#locationStep")).toBeVisible();
  await page.locator("#flowBack").click();
  await expect(page.locator("#idleStep")).toBeVisible();
  await expect(page.locator("#eventCount")).toHaveText("0 Ereignisse");
  await page.locator('[data-tab="setup"]').click();
  await expect(page.locator("#shotAttackerOrder")).toHaveValue("last");
});
