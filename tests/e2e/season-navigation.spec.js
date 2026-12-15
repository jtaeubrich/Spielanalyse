import {test,expect} from "@playwright/test";
import {readFile} from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";

const fixture=JSON.parse(await readFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)),"../fixtures/hkn_reference.json"),"utf8"));
const upload=(name,game)=>({name,mimeType:"application/json",buffer:Buffer.from(JSON.stringify(game))});
const game=(name,{events=[],home="HC Bremen",away="Gegner"}={})=>{
  const copy=structuredClone(fixture);
  copy.gameName=name;
  copy.gameDate=name==="Bremen Saisonspiel"?"2026-11-02T16:00:00":"2026-10-26T16:00:00";
  copy.home.name=home;copy.away.name=away;copy.events=events;
  copy.isHistorical=false;copy.isVideoscoutingFile=false;
  copy.ownTeam="home";
  return copy;
};
async function openSeasonSetup(page){
  await page.locator('[data-tab="setup"]').click();
  if(await page.locator("#setupModeSeason").isVisible())
    await page.locator("#setupModeSeason").click();
  else {
    await page.locator('[data-tab="home"]').click();
    await page.locator("#homeChooseSeason").click();
    await page.locator("#homeOpen").click();
    await page.locator("#homeAdvanced").click();
  }
  await expect(page.locator("#seasonName")).toBeVisible();
}
async function newSeason(page,name){
  page.once("dialog",dialog=>dialog.accept(name));
  await page.locator("#seasonNew").click();
  await expect(page.locator("#seasonName")).toHaveValue(name);
}

test("Setup separates individual games and season administration from Saisonanalyse",async({page})=>{
  await page.goto("/");
 await page.locator('[data-tab="setup"]').click();
  await expect(page.locator("#setupSinglePanel")).toBeVisible();
  await expect(page.locator("#setupSeasonPanel")).toBeHidden();
  await openSeasonSetup(page);
  await expect(page.locator("#seasonHandball360Open")).toBeVisible();
  await expect(page.locator("#newGame")).toBeHidden();
  await page.locator('[data-tab="analysis"]').click();
  await page.locator("#analysisSeasonSubtab").click();
  await expect(page.locator("#seasonStats")).toBeVisible();
  await expect(page.locator("#seasonHandball360Open")).toBeHidden();
  await page.locator('[data-tab="setup"]').click();
  await page.locator("#setupModeSingle").click();
  await expect(page.locator("#newGame")).toBeVisible();
});

test("two separate seasons survive reload and never merge their match collections",async({page})=>{
  await page.goto("/");
 await page.locator('[data-tab="setup"]').click();
  await openSeasonSetup(page);
  const first=game("Kronshagen Saisonspiel",{home:"TSV Kronshagen",away:"VfL"});
  await page.locator("#seasonGameInput").setInputFiles(upload("kronshagen.json",first));
  await expect(page.locator("#seasonGameCount")).toContainText("1 Spiel");
  await page.locator("#seasonName").fill("Kronshagen – 2026/27");
  await page.locator("#seasonName").dispatchEvent("change");
  const kronshagenId=await page.locator("#seasonLibrarySelect").inputValue();
  await newSeason(page,"HC Bremen – 2026/27");
  const bremenId=await page.locator("#seasonLibrarySelect").inputValue();
  expect(bremenId).not.toBe(kronshagenId);
  await expect(page.locator("#seasonGameCount")).toContainText("0 Spiele");
  await page.locator("#seasonGameInput").setInputFiles(upload("bremen.json",game("Bremen Saisonspiel")));
  await expect(page.locator("#seasonGameCount")).toContainText("1 Spiel");
  await expect(page.locator("#seasonLibrarySelect option")).toHaveCount(2);
  await page.locator("#seasonLibrarySelect").selectOption(kronshagenId);
  await expect(page.locator("#seasonName")).toHaveValue("Kronshagen – 2026/27");
  await expect(page.locator("#seasonGameList")).toContainText("Kronshagen Saisonspiel");
  await expect(page.locator("#seasonGameList")).not.toContainText("Bremen Saisonspiel");
  await page.reload();
  await openSeasonSetup(page);
  await expect(page.locator("#seasonLibrarySelect option")).toHaveCount(2);
  await expect(page.locator("#seasonLibrarySelect")).toHaveValue(kronshagenId);
  await page.locator("#seasonLibrarySelect").selectOption(bremenId);
  await expect(page.locator("#seasonGameList")).toContainText("Bremen Saisonspiel");
  await expect(page.locator("#seasonGameList")).not.toContainText("Kronshagen Saisonspiel");
  await page.locator("#seasonLibrarySelect").selectOption(kronshagenId);
  await expect(page.locator("#seasonGameList")).toContainText("Kronshagen Saisonspiel");
});

test("season fixture preview never leaks into independent match analysis",async({page})=>{
  await page.goto("/");
 await page.locator('[data-tab="setup"]').click();
  const active=game("Aktives Scouting",{events:[],home:"Mein Live-Team",away:"Gegner"});
  await page.locator("#continueGameInput").setInputFiles(upload("aktives-match.json",active));
  await expect(page.locator("#setupHomeName")).toHaveValue("Mein Live-Team");
  await openSeasonSetup(page);
  const archived=game("Bremen Saisonspiel",{events:[
    {id:"goal-1",type:"goal",team:"home",time:120,scoreH:1,scoreA:0,pId:null,z:"RL",gz:"UL"}
  ]});
  await page.locator("#seasonGameInput").setInputFiles(upload("archive.json",archived));
  await page.locator('[data-tab="analysis"]').click();
  const select=page.locator("#analysisGamePicker");
  await expect(select).toBeVisible();
  await expect(select.locator("option")).toHaveCount(2);
  await select.selectOption({index:1});
  await expect(page.locator("#analysisGamePickerStatus")).toContainText("Bremen Saisonspiel");
  await expect(page.locator("#analysisStats")).toContainText("1");
  await expect(page.locator("#analysisToVideo")).toBeDisabled();
  // The visible header follows the selected season preview, but the independent
  // scouting session remains preserved separately.
  await expect(page.locator("#score")).toHaveText("1 : 0");
  const standalone=await page.evaluate(()=>JSON.parse(localStorage.getItem("handballSpielanalyse.independentSession")));
  expect(standalone.state.gameName).toBe("Aktives Scouting");
  expect(standalone.state.events).toHaveLength(0);
  await page.locator('[data-tab="home"]').click();
  await page.locator("#homeChooseGame").click();
  await page.locator("#homeOpen").click();
  await page.locator("#homeAdvanced").click();
  await expect(page.locator("#setupHomeName")).toHaveValue("Mein Live-Team");
  await page.locator('[data-tab="match"]').click();
  await expect(page.locator("#eventCount")).toContainText("0 Ereignisse");
  await page.locator('[data-tab="analysis"]').click();
  // Returning to an independent match intentionally hides season selection.
  // The archived season is retained, but it is no longer the active context.
  await expect(select).toBeHidden();
  await expect(page.locator("#analysisSeasonSubtab")).toBeHidden();
  await expect(page.locator("#analysisPerspectiveControl")).toBeVisible();
  await expect(page.locator("#analysisPerspectiveSelect")).toHaveValue("neutral");
  await expect(page.locator("#analysisToVideo")).toBeEnabled();
  await expect(page.locator("#analysisStats .metric").first().locator("strong")).toHaveText("0");
  await expect(page.locator("#score")).toHaveText("0 : 0");
});

test("an imported season fixture displays its official match URL and pre-fills the setup link",async({page})=>{
  await page.goto("/");
  await openSeasonSetup(page);
  const fixture=game("Kronshagen vs Flensburg",{home:"TSV Kronshagen",away:"SG Flensburg-Handewitt II"});
  fixture.officialSource={provider:"handball.net",matchId:"378112",matchDate:"2026-11-07"};
  await page.locator("#seasonGameInput").setInputFiles(upload("spiel_378112.json",fixture));
  await expect(page.locator("#seasonGameList")).toContainText("Handball.net");
  await expect(page.locator('#seasonGameList a[href="https://www.handball.net/match/378112"]')).toHaveCount(1);
  await page.locator("#setupModeSingle").click();
  await page.locator("#setupSeasonGameSelect").selectOption({index:1});
  await expect(page.locator("#setupSeasonRosterRefresh")).toBeEnabled();
  await expect(page.locator("#setupSeasonMatchLink")).toHaveAttribute("href","https://www.handball.net/match/378112");
  await page.locator("#setupSeasonContinue").click();
  await expect(page.locator("#existingH360Url")).toHaveValue("https://www.handball.net/match/378112");
  await page.reload();
  await page.locator('[data-tab="setup"]').click();
  await page.locator("#setupModeSingle").click();
  await page.locator("#setupSeasonGameSelect").selectOption({index:1});
  await expect(page.locator("#setupSeasonMatchLink")).toHaveAttribute("href","https://www.handball.net/match/378112");
});

test("season exports use the same short team-and-year basename for JSON and ZIP",async({page})=>{
  await page.goto("/");
  await openSeasonSetup(page);
  await page.locator("#seasonGameInput").setInputFiles(upload("kronshagen.json",
    game("Kronshagen Saisonspiel",{home:"TSV Kronshagen",away:"VfL Bad Schwartau II"})));
  await page.locator("#seasonName").fill("TSV Kronshagen · Saison 2026/27");
  await page.locator("#seasonName").dispatchEvent("change");
  await page.locator("#seasonPreferredTeam").selectOption({label:"TSV Kronshagen"});
  await expect(page.locator("#setupExportPanel #seasonExport")).toBeVisible();
  await expect(page.locator("#setupExportPanel #seasonArchiveExport")).toBeVisible();
  await expect(page.locator("#seasonExport")).toBeEnabled();
  await expect(page.locator("#seasonArchiveExport")).toBeEnabled();
  const [json]=await Promise.all([page.waitForEvent("download"),page.locator("#seasonExport").click()]);
  expect(json.suggestedFilename()).toBe("TSV_Kronshagen_2026-27.json");
  const [zip]=await Promise.all([page.waitForEvent("download"),page.locator("#seasonArchiveExport").click()]);
  expect(zip.suggestedFilename()).toBe("TSV_Kronshagen_2026-27_archiv.zip");
});


test("export controls live in Setup and an independent game exports without replacing storage",async({page})=>{
  await page.goto("/");
  await expect(page.locator(".filebar #saveBtn")).toHaveCount(1);
  await expect(page.locator(".filebar #saveAsBtn")).toHaveCount(0);
  await page.locator('[data-tab="setup"]').click();
  await expect(page.locator("#setupExportPanel")).toBeVisible();
  await expect(page.locator("#saveAsBtn")).toBeVisible();
  await expect(page.locator("#seasonExport")).toBeDisabled();
  await expect(page.locator("#seasonArchiveExport")).toBeDisabled();
  const source=game("Unabhängiges Einzelspiel",{home:"TSV Kronshagen",away:"VfL"});
  await page.locator("#continueGameInput").setInputFiles(upload("original.json",source));
  await page.locator('[data-tab="setup"]').click();
  const [download]=await Promise.all([
    page.waitForEvent("download"),page.locator("#saveAsBtn").click()
  ]);
  const exported=JSON.parse(await readFile(await download.path(),"utf8"));
  expect(exported.gameName).toBe("Unabhängiges Einzelspiel");
  expect(exported.home.name).toBe("TSV Kronshagen");
  await expect(page.locator("#setupHomeName")).toHaveValue("TSV Kronshagen");
  await expect(page.locator(".filebar #saveBtn")).toHaveCount(1);
});

test("a passive season analysis preview exports the selected game without opening editing",async({page})=>{
  await page.goto("/");
  await openSeasonSetup(page);
  const fixture=game("Bremen Saisonspiel",{events:[
    {id:"goal-export",type:"goal",team:"home",time:120,scoreH:1,scoreA:0,pId:null,z:"RL",gz:"UL"}
  ]});
  await page.locator("#seasonGameInput").setInputFiles(upload("bremen.json",fixture));
  await expect(page.locator("#seasonExport")).toBeEnabled();
  await expect(page.locator("#seasonArchiveExport")).toBeEnabled();
  await page.locator('[data-tab="analysis"]').click();
  // A passive preview only auto-selects previously edited or completed games.
  // Select the requested season game explicitly so this test also works
  // before and after its fixture date.
  await expect(page.locator("#analysisGamePicker option")).toHaveCount(2);
  const targetId=await page.locator("#analysisGamePicker option").nth(1).getAttribute("value");
  expect(targetId).toBeTruthy();
  await page.locator("#analysisGamePicker").selectOption(targetId);
  await expect(page.locator("#analysisGamePicker")).toHaveValue(targetId);
  await expect(page.locator('[data-tab="video"]')).toBeHidden();
  await page.locator('[data-tab="setup"]').click();
  const [download]=await Promise.all([
    page.waitForEvent("download"),page.locator("#saveAsBtn").click()
  ]);
  const exported=JSON.parse(await readFile(await download.path(),"utf8"));
  expect(exported.gameName).toBe("Bremen Saisonspiel");
  expect(exported.events).toHaveLength(1);
  expect(exported.events[0].id).toBe("goal-export");
  await page.locator('[data-tab="analysis"]').click();
  await expect(page.locator('[data-tab="video"]')).toBeHidden();
  await expect(page.locator("#analysisOpenSeasonGame")).toBeVisible();
});

test("replacing the active season game JSON keeps repaired timestamps through autosave and reopening",async({page})=>{
  const original=game("Aktives Saisonspiel",{events:[
    {id:"goal-1",type:"goal",team:"home",half:1,time:35,scoreH:1,scoreA:0,pId:null},
    {id:"goal-2",type:"goal",team:"home",half:1,time:281,scoreH:2,scoreA:0,pId:null}
  ],home:"TSV Kronshagen",away:"Gast"});
  original.video={...original.video,h1SyncRealTime:11,h2SyncRealTime:2321,
    h1LiveStartMs:null,h2LiveStartMs:null,youtubeId:null,youtubeUrl:null,syncUnit:"seconds"};
  original.liveScoutingCompleted=true;
  const repaired=structuredClone(original);
  repaired.video.h1LiveStartMs=148000;
  repaired.video.h2LiveStartMs=2458000;
  repaired.events[0].realTime=182611;
  repaired.events[1].realTime=451957;
  repaired.events[1].videoAnnotation={shapes:[],comment:"Korrigierte Szene"};
  const session=()=>page.evaluate(()=>JSON.parse(localStorage.getItem("handballSpielanalyse.session")));
  await page.goto("/");
  await openSeasonSetup(page);
  await page.locator("#seasonGameInput").setInputFiles(upload("active-season.json",original));
  await expect(page.locator("#seasonGameCount")).toContainText("1 Spiel");
  await page.locator("#setupModeSingle").click();
  await page.locator("#setupSeasonGameSelect").selectOption({index:1});
  await page.locator("#setupSeasonContinue").click();
  await expect.poll(async()=>(await session())?.state?.gameName).toBe(original.gameName);
  const linkedId=(await session()).seasonGameId;
  expect(linkedId).toBeTruthy();
  await openSeasonSetup(page);
  expect((await session()).seasonGameId).toBe(linkedId);
  const details=page.locator("#seasonGamesDetails");
  if(!await details.evaluate(el=>el.open))await details.locator("summary").click();
  const replaceButton=page.locator("#seasonGameList").getByRole("button",{name:"JSON ersetzen",exact:true});
  await expect(replaceButton).toBeVisible();
  const [chooser]=await Promise.all([page.waitForEvent("filechooser"),replaceButton.click()]);
  await chooser.setFiles(upload("active-season.json",repaired));
  await expect(page.locator("#toast")).toHaveText("Saisonspiel aktualisiert");
  await expect.poll(async()=>(await session())?.state?.events?.[1]?.realTime).toBe(451957);
  expect((await session()).state.video.h1LiveStartMs).toBe(148000);
  expect((await session()).seasonGameId).toBe(linkedId);

  // The key regression was the previous session overwriting the new archive
  // on the next save/open. Verify both the live session and archived copy.
  const reopen=async()=>{
    await page.locator('[data-tab="home"]').click();
    await page.locator("#homeChooseSeason").click();
    await page.locator("#homeOpen").click();
    await page.locator("#homeLibraryList .home-list-row").first()
      .getByRole("button",{name:"Öffnen",exact:true}).click();
    await page.locator("#homeSeasonGames").getByRole("button",{name:"Fortsetzen",exact:true}).click();
    await expect(page.locator("#setupContextTitle")).toContainText("Saisonspiel");
  };
  await reopen();
  await expect.poll(async()=>(await session())?.state?.events?.[0]?.realTime).toBe(182611);
  await page.reload();
  await reopen();
  await expect.poll(async()=>(await session())?.state?.events?.[1]?.realTime).toBe(451957);
  expect((await session()).state.video.h2LiveStartMs).toBe(2458000);
  expect((await session()).state.events[1].videoAnnotation.comment).toBe("Korrigierte Szene");
  expect((await session()).seasonGameId).toBe(linkedId);
});
