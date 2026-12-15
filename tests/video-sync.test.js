import { describe, expect, test } from "vitest";
import {
  syncPointSeconds,
  sortMatchEventsByGameTime,
  matchEventForVideoTime,
  eventHalf,
  syncForHalf,
  halfSyncFromOfficialGoal,
  eventVideoSeconds,
  eventVideoPosition,
  estimateReviewGameTime,
  reviewPosition,
  eventRealTimeFromVideoPosition,
  planEventVideoAlignment,
  videoScoutingEventStamp,
  reconstructedGameClock,
  scoreAtVideoPosition
} from "../src/video-sync.js";


describe("half-time video synchronization from an official goal",()=>{
  const goal=(time,half=1)=>({
    id:"official-goal",type:"goal",officialSource:"handball.net",
    time,half,realTime:null,scoreH:1,scoreA:0
  });
  test("supports negative H1 sync when footage starts five seconds late",()=>{
    const reference=goal(40),video={syncUnit:"seconds",h2SyncRealTime:1620};
    const original=structuredClone(reference),before=structuredClone(video);
    const result=halfSyncFromOfficialGoal(reference,35,{video,durationMinutes:25});
    expect(result).toMatchObject({half:1,officialTime:40,offsetSeconds:-5});
    expect(result.video.h1SyncRealTime).toBe(-5);
    expect(result.video.kickoff).toBe(-5);
    expect(result.video.h2SyncRealTime).toBe(1620);
    expect(reference).toEqual(original);
    expect(video).toEqual(before);
    const early={type:"yellow",officialSource:"handball.net",time:3,half:1,realTime:null};
    const beforeCamera={type:"goal",officialSource:"handball.net",time:6,half:1,realTime:null};
    const later={type:"goal",officialSource:"handball.net",time:50,half:1,realTime:null};
    const options={video:result.video,isVideoscoutingFile:true,
      events:[early,beforeCamera,reference,later],durationMinutes:25};
    expect(eventVideoPosition(early,options).status).toBe("unassigned");
    expect(eventVideoPosition(beforeCamera,options)).toEqual({seconds:1,status:"estimated"});
    expect(eventVideoPosition(reference,options)).toEqual({seconds:35,status:"estimated"});
    expect(eventVideoPosition(later,options)).toEqual({seconds:45,status:"estimated"});
  });
  test("H2 sync is independent of H1 and accounts for the half's start time",()=>{
    const video={syncUnit:"seconds",h1SyncRealTime:-5,kickoff:-5};
    const result=halfSyncFromOfficialGoal(goal(1540,2),1620,{video,durationMinutes:25});
    expect(result).toMatchObject({half:2,officialTime:1540,offsetSeconds:1580});
    expect(result.video).toMatchObject({h1SyncRealTime:-5,h2SyncRealTime:1580});
    expect(eventVideoPosition({
      type:"goal",officialSource:"handball.net",time:1510,half:2,realTime:null
    },{video:result.video,isVideoscoutingFile:true,durationMinutes:25}))
      .toEqual({seconds:1590,status:"estimated"});
  });
  test("preserves confirmed video offsets and preexisting anchor metadata",()=>{
    const confirmed=goal(52);
    confirmed.realTime=49000;
    const result=halfSyncFromOfficialGoal(goal(40),35,{
      video:{syncUnit:"ms",h1SyncRealTime:0,reviewClockAnchors:[
        {half:1,videoAt:23,gameAt:28,running:false}
      ]},durationMinutes:25
    });
    expect(result.video.h1SyncRealTime).toBe(-5000);
    expect(result.video.reviewClockAnchors).toHaveLength(1);
    expect(eventVideoPosition(confirmed,{
      events:[confirmed],video:result.video,isVideoscoutingFile:true
    })).toEqual({seconds:49,status:"confirmed"});
  });
  test("requires an official goal and a real nonnegative video position",()=>{
    expect(()=>halfSyncFromOfficialGoal({type:"goal",time:40},35))
      .toThrow(/offiziellen/);
    expect(()=>halfSyncFromOfficialGoal({...goal(40),type:"2min"},35))
      .toThrow(/Tor/);
    expect(()=>halfSyncFromOfficialGoal(goal(40),NaN)).toThrow(/Videoposition/);
    expect(()=>halfSyncFromOfficialGoal(goal(40),-1)).toThrow(/Videoposition/);
    expect(()=>halfSyncFromOfficialGoal(goal(0,2),5)).toThrow(/außerhalb/);
  });
});

describe("video synchronization core", () => {
  test("normalizes sync points in seconds or legacy milliseconds", () => {
    expect(syncPointSeconds(12.5, "seconds")).toBe(12.5);
    expect(syncPointSeconds(12500, "ms")).toBe(12.5);
    expect(Number.isNaN(syncPointSeconds(null))).toBe(true);
  });

  test("derives event half with legacy boundary behavior", () => {
    expect(eventHalf({ time: 1499 }, 25)).toBe(1);
    expect(eventHalf({ time: 1500 }, 25)).toBe(1);
    expect(eventHalf({ time: 1500 }, 25, { boundaryToSecondHalf: true })).toBe(2);
    expect(eventHalf({ time: 10, half: 2 }, 25)).toBe(2);
  });

  test("uses kickoff as first-half sync fallback", () => {
    expect(syncForHalf({ kickoff: 3.25, syncUnit: "seconds" }, 1)).toBe(3.25);
    expect(syncForHalf({ h2SyncRealTime: 1800 }, 2)).toBe(1800);
  });

  test("video-scouting event video offset stays absolute across halves", () => {
    const event = {half:2,time:1520,realTime:1620000};
    expect(eventVideoSeconds(event,{video:{h1SyncRealTime:5,h2SyncRealTime:1600},isVideoscoutingFile:true,durationMinutes:25})).toBe(1620);
  });

  test("never derives video offset from game time for unassigned video events", () => {
    const event={type:"goal",time:740,half:1,realTime:null};
    expect(Number.isNaN(eventVideoSeconds(event,{isVideoscoutingFile:true,video:{h1SyncRealTime:5},durationMinutes:25}))).toBe(true);
  });

  test("preserves null game time for a pure video event", () => {
    const event={type:"goal",time:null,displayTime:null,half:null,realTime:754000};
    expect(eventVideoSeconds(event,{isVideoscoutingFile:true,video:{},durationMinutes:25})).toBe(754);
  });

  test("estimates official first-half video positions from H1 sync", () => {
    const e={officialSource:"handball.net",time:120,half:1,realTime:null};
    expect(eventVideoPosition(e,{isVideoscoutingFile:true,video:{h1SyncRealTime:8},durationMinutes:25}).seconds).toBe(128);
    expect(eventVideoPosition(e,{isVideoscoutingFile:true,video:{h1SyncRealTime:8}}).status).toBe("estimated");
    expect(e.realTime).toBeNull();
  });

  test("uses H2 sync separately and does not invent missing synchronization", () => {
    const e={officialSource:"handball.net",time:1515,half:2,realTime:null};
    expect(eventVideoPosition(e,{isVideoscoutingFile:true,video:{h1SyncRealTime:5,h2SyncRealTime:1800},durationMinutes:25}).seconds).toBe(1815);
    expect(eventVideoPosition(e,{isVideoscoutingFile:true,video:{h1SyncRealTime:5},durationMinutes:25}).status).toBe("unassigned");
  });

  test("manual timestamp takes priority and acts as a post-cut anchor", () => {
    const anchor={officialSource:"handball.net",time:200,half:1,realTime:96000,officialTimestamp:"2026-10-03T16:03:20Z"};
    const next={officialSource:"handball.net",time:230,half:1,realTime:null,officialTimestamp:"2026-10-03T16:03:50Z"};
    const options={isVideoscoutingFile:true,video:{h1SyncRealTime:8},events:[anchor,next],durationMinutes:25};
    expect(eventVideoPosition(anchor,options)).toEqual({seconds:96,status:"confirmed"});
    expect(eventVideoPosition(next,options)).toEqual({seconds:126,status:"estimated"});
  });

  test("an event without official time stays unassigned", () => {
    const e={time:null,half:null,realTime:null};
    expect(eventVideoPosition(e,{isVideoscoutingFile:true,video:{h1SyncRealTime:8}}).status).toBe("unassigned");
  });

  test("maps video-scouting realTime directly to video seconds", () => {
    expect(eventVideoSeconds(
      { time: 30, realTime: 12345, half: 1 },
      {
        video: {},
        isVideoscoutingFile: true,
        durationMinutes: 25
      }
    )).toBe(12.345);
  });

  test("maps live timestamps through half sync points", () => {
    const video = {
      h1SyncRealTime: 5,
      h1LiveStartMs: 100000,
      syncUnit: "seconds"
    };
    const event = {
      half: 1,
      time: 10,
      realTime: 112000
    };

    expect(eventVideoSeconds(event, {
      video,
      isVideoscoutingFile: false,
      durationMinutes: 25
    })).toBe(17);
  });

  test("maps second-half game time without realTime", () => {
    const video = {
      h1SyncRealTime: 2,
      h2SyncRealTime: 1600,
      syncUnit: "seconds"
    };
    const event = {
      half: 2,
      time: 1510
    };

    expect(eventVideoSeconds(event, {
      video,
      durationMinutes: 25
    })).toBe(1610);
  });

  test("interpolates review game time between known events", () => {
    const video = {
      h1SyncRealTime: 0,
      syncUnit: "seconds"
    };
    const events = [
      { half: 1, time: 10, realTime: 10000 },
      { half: 1, time: 30, realTime: 30000 }
    ];

    expect(estimateReviewGameTime(20, 1, {
      events,
      video,
      isVideoscoutingFile: true,
      durationMinutes: 25
    })).toBe(20);
  });

  test("selects second half near its sync marker", () => {
    const result = reviewPosition(1600, {
      events: [],
      video: {
        h1SyncRealTime: 5,
        h2SyncRealTime: 1600,
        h2LiveStartMs: 500000,
        syncUnit: "seconds"
      },
      durationMinutes: 25
    });

    expect(result).toEqual({
      half: 2,
      elapsed: 0,
      time: 1500,
      realTime: 500000
    });
  });

  test("returns null before first-half sync", () => {
    expect(reviewPosition(2, {
      video: { h1SyncRealTime: 5, syncUnit: "seconds" }
    })).toBeNull();
  });

  test("writes event realTime from current video position", () => {
    expect(eventRealTimeFromVideoPosition(
      { half: 2, time: 1600 },
      1700,
      {
        video: {
          h2SyncRealTime: 1600,
          h2LiveStartMs: 300000,
          syncUnit: "seconds"
        },
        durationMinutes: 25
      }
    )).toEqual({
      ok: true,
      half: 2,
      realTime: 400000
    });
  });

  test("reports missing sync instead of inventing a timestamp", () => {
    expect(eventRealTimeFromVideoPosition(
      { half: 2, time: 1600 },
      1700,
      { video: {}, durationMinutes: 25 }
    )).toEqual({
      ok: false,
      reason: "missing-sync",
      half: 2
    });
  });
});


describe("new video scouting event timestamps", () => {
  test("stores estimated first-half game clock and absolute video time", () => {
    expect(videoScoutingEventStamp(145, {
      video: { h1SyncRealTime: 20, syncUnit: "seconds" },
      isVideoscoutingFile: true, durationMinutes: 25
    })).toEqual({ time: 125, displayTime: "2:05", half: 1, realTime: 145000 });
  });
  test("stores second-half game clock based on H2 sync", () => {
    expect(videoScoutingEventStamp(1650, {
      video: { h1SyncRealTime: 10, h2SyncRealTime: 1600 },
      isVideoscoutingFile: true, durationMinutes: 25
    })).toEqual({ time: 1550, displayTime: "25:50", half: 2, realTime: 1650000 });
  });
  test("uses interpolated existing event time where available", () => {
    expect(videoScoutingEventStamp(180, {
      video: { h1SyncRealTime: 20 },
      events: [
        { half: 1, time: 100, realTime: 120000 },
        { half: 1, time: 160, realTime: 240000 }
      ],
      isVideoscoutingFile: true, durationMinutes: 25
    })).toEqual({ time: 130, displayTime: "2:10", half: 1, realTime: 180000 });
  });
  test("preserves video time but no estimated game time without sync", () => {
    expect(videoScoutingEventStamp(145, {
      video: {}, isVideoscoutingFile: true, durationMinutes: 25
    })).toEqual({ time: null, displayTime: null, half: null, realTime: 145000 });
  });
});

describe("video cuts and confirmed positioning anchors", () => {
  test("shifts only subsequent estimated events after setting a corrected video position", () => {
    const previous={officialSource:"handball.net",half:1,time:80,realTime:null};
    const anchor={officialSource:"handball.net",half:1,time:100,realTime:null};
    const next={officialSource:"handball.net",half:1,time:115,realTime:null};
    const later={officialSource:"handball.net",half:1,time:130,realTime:90000};
    const after={officialSource:"handball.net",half:1,time:140,realTime:null};
    const options={isVideoscoutingFile:true,video:{h1SyncRealTime:10},events:[previous,anchor,next,later,after],durationMinutes:25};
    expect(eventVideoPosition(previous,options).seconds).toBe(90);
    expect(eventVideoPosition(next,options).seconds).toBe(125);
    anchor.realTime=70000;
    expect(eventVideoPosition(previous,options).seconds).toBe(90);
    expect(eventVideoPosition(anchor,options)).toEqual({seconds:70,status:"confirmed"});
    expect(eventVideoPosition(next,options)).toEqual({seconds:85,status:"estimated"});
    expect(eventVideoPosition(later,options)).toEqual({seconds:90,status:"confirmed"});
    expect(eventVideoPosition(after,options)).toEqual({seconds:100,status:"estimated"});
    expect(next.realTime).toBeNull();
  });
  test("manual anchor works without an initial half sync", () => {
    const anchor={officialSource:"handball.net",half:2,time:1600,realTime:600000};
    const next={officialSource:"handball.net",half:2,time:1620,realTime:null};
    const options={isVideoscoutingFile:true,video:{},events:[anchor,next],durationMinutes:25};
    expect(eventVideoPosition(next,options)).toEqual({seconds:620,status:"estimated"});
  });
  test("confirmed anchor in H1 never shifts H2 estimates", () => {
    const h1={officialSource:"handball.net",half:1,time:200,realTime:80000};
    const h2={officialSource:"handball.net",half:2,time:1510,realTime:null};
    const options={isVideoscoutingFile:true,video:{h2SyncRealTime:400},events:[h1,h2],durationMinutes:25};
    expect(eventVideoPosition(h2,options)).toEqual({seconds:410,status:"estimated"});
  });
});

describe("reconstructed clock manual controls",()=>{
 test("manual pause survives later estimated events",()=>{
   const events=[{video:20,game:20},{video:60,game:500},{video:90,game:550}];
   const anchors=[{half:1,videoAt:40,gameAt:40,running:false}];
   expect(reconstructedGameClock(100,1,0,1500,events,anchors)).toMatchObject({seconds:40,running:false});
 });
 test("manual resume runs at normal speed despite later event timing",()=>{
   const events=[{video:60,game:500},{video:90,game:550}];
   const anchors=[{half:1,videoAt:40,gameAt:40,running:false},{half:1,videoAt:70,gameAt:40,running:true}];
   expect(reconstructedGameClock(80,1,0,1500,events,anchors)).toMatchObject({seconds:50,running:true});
 });
 test("estimated events never accelerate clock beyond video elapsed time",()=>{
   const events=[{video:20,game:800},{video:40,game:900}];
   expect(reconstructedGameClock(30,1,0,1500,events,[]).seconds).toBe(810);
 });
});

describe("score displayed beside reconstructed video clock",()=>{
 test("counts only goals reached at video position",()=>{
  const events=[
   {type:"goal",team:"home",time:20,half:1,realTime:25000,officialSource:"handball.net"},
   {type:"goal",team:"away",time:40,half:1,realTime:null,officialSource:"handball.net"},
   {type:"goal",team:"home",time:70,half:1,realTime:75000,officialSource:"handball.net"}
  ];
  const options={events,video:{h1SyncRealTime:5},isVideoscoutingFile:true,durationMinutes:25};
  expect(scoreAtVideoPosition(30,options)).toEqual([1,0]);
  expect(scoreAtVideoPosition(50,options)).toEqual([1,1]);
  expect(scoreAtVideoPosition(80,options)).toEqual([2,1]);
 });
 test("does not count goals from a future half",()=>{
  const events=[{type:"goal",team:"home",time:1510,half:2,realTime:null,officialSource:"handball.net"}];
  expect(scoreAtVideoPosition(100,{events,video:{h1SyncRealTime:0,h2SyncRealTime:1500},isVideoscoutingFile:true})).toEqual([0,0]);
 });
});

describe("penalty moved earlier than official game clock",()=>{
 test("penalty video anchor cannot pull subsequent estimated goal ahead of the score",()=>{
  const previous={type:"goal",team:"home",half:2,time:2384,realTime:2890912,officialSource:"handball.net"};
  const penalty={type:"2min",team:"away",half:2,time:2495,realTime:2859597,officialSource:"handball.net"};
  const awayGoal={type:"goal",team:"away",half:2,time:2406,realTime:null,officialSource:"handball.net"};
  const nextHome={type:"goal",team:"home",half:2,time:2438,realTime:null,officialSource:"handball.net"};
  const options={isVideoscoutingFile:true,durationMinutes:25,events:[previous,penalty,awayGoal,nextHome],video:{h2SyncRealTime:1700}};
  expect(eventVideoPosition(nextHome,options).seconds).toBe(2944.912);
  expect(scoreAtVideoPosition(2900,options)).toEqual([1,0]);
  expect(eventVideoPosition(penalty,options).seconds).toBeCloseTo(2859.597);
 });
});

describe("Match event list: game-time order independent of video-time follow",()=>{
  const entries=[
    {index:0,event:{type:"miss",officialSource:"handball.net",time:420,displayTime:"07:00"},at:653.8},
    {index:1,event:{type:"goal",officialSource:"handball.net",time:659,displayTime:"10:59"},at:681},
    {index:2,event:{type:"yellow",time:571,displayTime:"09:31",realTime:804800},at:804.8},
    {index:3,event:{type:"goal",time:742,displayTime:"12:22",realTime:880000},at:880},
    {index:4,event:{type:"miss",time:692,displayTime:"11:32",realTime:926800},at:926.8}
  ];
  test("mixed official and manual events appear in ascending game time even when video time crosses",()=>{
    const before=structuredClone(entries);
    const sorted=sortMatchEventsByGameTime(entries);
    expect(sorted.map(x=>x.event.displayTime)).toEqual([
      "07:00","09:31","10:59","11:32","12:22"
    ]);
    expect(sorted.map(x=>x.at)).toEqual([653.8,804.8,681,926.8,880]);
    expect(entries).toEqual(before);
  });
  test("keeps equal game times stable and puts unscheduled events last",()=>{
    const input=[
      {index:3,event:{type:"keyMoment",time:null},at:300},
      {index:2,event:{type:"yellow",time:40},at:62},
      {index:1,event:{type:"goal",time:40},at:50},
      {index:0,event:{type:"miss",time:30},at:75}
    ];
    expect(sortMatchEventsByGameTime(input).map(x=>x.index)).toEqual([0,1,2,3]);
    expect(input.map(x=>x.index)).toEqual([3,2,1,0]);
  });
  test("Zur Videozeit selects the next video position, not the next row by game time",()=>{
    const chronological=sortMatchEventsByGameTime(entries);
    expect(matchEventForVideoTime(chronological,700)?.index).toBe(2);
    expect(matchEventForVideoTime(chronological,676)?.index).toBe(1);
    expect(matchEventForVideoTime(chronological,920)?.index).toBe(4);
    expect(matchEventForVideoTime(chronological,1200)?.index).toBe(4);
    expect(matchEventForVideoTime(chronological,NaN)).toBeNull();
    expect(matchEventForVideoTime([{index:0,event:{time:50},at:NaN}],100)).toBeNull();
  });
});

describe("alignment of recorded video jump marks", () => {
  test("uses game order and applies the same offset to recorded events in the reference half", () => {
    const later = { time: 90, realTime: 305000, half: 1 };
    const earlier = { time: 59, realTime: 267000, half: 1 };
    const tieBefore = { time: 60, realTime: 270000, half: 1 };
    const anchor = { time: 60, realTime: 271000, half: 1 };
    const tieAfter = { time: 60, realTime: 272000, half: 1 };
    const estimated = { time: 70, realTime: null, half: 1, officialSource: "handball360" };
    const secondHalf = { time: 1500, realTime: 1820000, half: 2 };
    const events = [later, earlier, tieBefore, anchor, tieAfter, estimated, secondHalf];
    const options = { events, video: { h1SyncRealTime: 15, h1LiveStartMs: 200000 } };

    expect(planEventVideoAlignment(anchor, 93.5, options)).toEqual({
      ok: true, half: 1, offsetMs: 7500, estimatedCount: 1,
      updates: [
        { event: anchor, realTime: 278500 },
        { event: later, realTime: 312500 },
        { event: tieAfter, realTime: 279500 },
        { event: estimated, realTime: 289500 }
      ]
    });
    expect(events.map(event => event.realTime)).toEqual([
      305000, 267000, 270000, 271000, 272000, null, 1820000
    ]);
  });

  test("accepts negative offsets and rejects a reference without a recorded time", () => {
    const anchor = { time: 60, realTime: 65000, half: 1 };
    const later = { time: 90, realTime: 95000, half: 1 };
    const estimated = { time: 70, realTime: null, half: 1 };
    const options = { events: [anchor, later, estimated], isVideoscoutingFile: true };
    expect(planEventVideoAlignment(anchor, 59, options)).toMatchObject({
      ok: true, offsetMs: -6000, updates: [
        { event: anchor, realTime: 59000 }, { event: later, realTime: 89000 }
      ]
    });
    expect(planEventVideoAlignment(estimated, 70, options)).toEqual({
      ok: false, reason: "missing-reference"
    });
  });
});

describe("alignment after missing live-scoping timestamps", () => {
  test("reconstructs following positions from the last recorded anchor, not the stopped game clock", () => {
    const earlier={id:1,half:1,time:240,realTime:390000};
    const anchor={id:2,half:1,time:281,realTime:452000};
    const missing={id:3,half:1,time:331};
    const later={id:4,half:1,time:739,realTime:1010000};
    const afterLater={id:5,half:1,time:749,realTime:null};
    const second={id:6,half:2,time:1569};
    const events=[earlier,anchor,missing,later,afterLater,second];
    const options={events,video:{h1SyncRealTime:11,h2SyncRealTime:2321,
      h1LiveStartMs:148000,h2LiveStartMs:2458000},durationMinutes:25};
    const before=structuredClone(events);
    const plan=planEventVideoAlignment(anchor,313,options);
    expect(plan).toMatchObject({ok:true,half:1,offsetMs:-2000,estimatedCount:2,
      updates:[{event:anchor,realTime:450000},{event:missing,realTime:500000},
        {event:later,realTime:1008000},{event:afterLater,realTime:1018000}]});
    expect(events).toEqual(before);
    for(const {event,realTime} of plan.updates) event.realTime=realTime;
    expect(eventVideoSeconds(missing,options)).toBe(363);
    expect(eventVideoSeconds(anchor,options)).toBe(313);
    expect(second.realTime).toBeUndefined();
    expect(earlier.realTime).toBe(390000);
  });

  test("allows an estimated live reference, including when every timestamp is missing", () => {
    const earlier={half:1,time:20},anchor={half:1,time:35},
      later={half:1,time:60,realTime:null},second={half:2,time:1520};
    const options={events:[earlier,anchor,later,second],
      video:{h1SyncRealTime:10,h2SyncRealTime:2000,h1LiveStartMs:123000}};
    expect(planEventVideoAlignment(anchor,50,options)).toMatchObject({
      ok:true,half:1,offsetMs:5000,estimatedCount:2,
      updates:[{event:anchor,realTime:163000},{event:later,realTime:188000}]
    });
    expect(planEventVideoAlignment(anchor,45,options)).toMatchObject({
      ok:true,offsetMs:0,estimatedCount:2
    });
    expect(earlier.realTime).toBeUndefined();
    expect(second.realTime).toBeUndefined();
  });

  test("uses the second-half sync independently and leaves H1 untouched", () => {
    const h1={half:1,time:1499,realTime:1700000};
    const reference={half:2,time:1569},following={half:2,time:1600};
    const options={events:[h1,reference,following],
      video:{h1SyncRealTime:11,h2SyncRealTime:2321,h2LiveStartMs:2458000}};
    expect(planEventVideoAlignment(reference,2400,options)).toMatchObject({
      ok:true,half:2,offsetMs:10000,estimatedCount:2,
      updates:[{event:reference,realTime:2537000},{event:following,realTime:2568000}]
    });
  });
});
