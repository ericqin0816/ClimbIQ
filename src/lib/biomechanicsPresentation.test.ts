import {describe, expect, it} from "vitest";
import type {BiomechanicsFrame, BiomechanicsResult} from "../types";
import {describeRunLead, describeSpeedTrace, describeWallPace, holdLevel, placeHolds, WALL_PLOT, wallPlotX, wallPlotY} from "./biomechanicsPresentation";

const frame = (rawTime:number):BiomechanicsFrame => ({rawTime,climbTime:rawTime,valid:true,
  poseDetected:true,poseSelected:true,landmarks:[],massCoverage:1,meanVisibility:1,
  smoothedWallCom:{xMeters:1,yMeters:rawTime},speedMps:1});
const result = (frames:BiomechanicsFrame[],startRawTime=0,endRawTime=1) => ({frames,startRawTime,endRawTime} as BiomechanicsResult);

describe("metric chart presentation",()=>{
  it("uses the same scale per metre on both axes",()=>{
    expect(wallPlotX(2)-wallPlotX(1)).toBe(wallPlotY(1)-wallPlotY(2));
    expect(WALL_PLOT.width/WALL_PLOT.height).toBe(3/15);
    expect(wallPlotX(3)-wallPlotX(0)).toBe(WALL_PLOT.width);
    expect(wallPlotY(0)-wallPlotY(15)).toBe(WALL_PLOT.height);
  });
  it("shows leading, internal and trailing missing time without filling it",()=>{
    const data=result([frame(.1),frame(.3),{...frame(.4),valid:false},frame(.6),frame(.8)]);
    const before=JSON.stringify(data);
    const view=describeSpeedTrace(data);
    expect(view.gaps).toEqual([
      {startRawTime:0,endRawTime:.1},{startRawTime:.3,endRawTime:.6},{startRawTime:.8,endRawTime:1},
    ]);
    expect(view.coverage).toBeCloseTo(.4);
    expect(JSON.stringify(data)).toBe(before);
  });
  it("does not give an isolated estimate continuous time coverage",()=>{
    const view=describeSpeedTrace(result([frame(.3)]));
    expect(view.chunks).toHaveLength(1);
    expect(view.coverage).toBe(0);
    expect(view.gaps).toEqual([{startRawTime:0,endRawTime:1}]);
  });
  it("uses native sample times and clips them to the accepted range",()=>{
    const view=describeSpeedTrace(result([
      {...frame(.11),decodedFrameRawTime:.1,sourceFrameDurationSeconds:.03},
      {...frame(.31),decodedFrameRawTime:.3,sourceFrameDurationSeconds:.03},
    ],.15,.25));
    expect(view.coverage).toBe(1);
    expect(view.gaps).toEqual([]);
  });
  it("does not turn missing speed or a large sampling gap into a connected line",()=>{
    const view=describeSpeedTrace(result([frame(.1),{...frame(.2),speedMps:undefined},frame(.3),frame(.8)]));
    expect(view.coverage).toBe(0);
    expect(view.chunks.every(chunk=>chunk.length===1)).toBe(true);
  });
});

describe("pace by wall height",()=>{
  const SURE = {split:"High",calibration:"High"} as const;
  // Ten samples a second at 2 m/s, except where a height is given its own speed.
  const climb = (speedAt:(height:number)=>number, keep:(height:number)=>boolean=()=>true) => {
    const frames:BiomechanicsFrame[]=[];
    let height=1, time=0;
    while(height<13.8){
      const valid=keep(height);
      frames.push({...frame(Number(time.toFixed(3))),valid,poseSelected:true,wallCom:{xMeters:1.5,yMeters:height},
        smoothedWallCom:valid?{xMeters:1.5,yMeters:height}:undefined,speedMps:valid?speedAt(height):undefined});
      height+=speedAt(height)*.1; time+=.1;
    }
    return {...result(frames,0,frames.at(-1)!.rawTime),settings:{sampleFps:10}} as BiomechanicsResult;
  };
  it("names the stretch that was slower than the rest",()=>{
    const pace=describeWallPace(climb(height=>height>=7&&height<8?.7:2));
    expect(pace.slowest).toMatchObject({fromMeters:7,toMeters:8});
    expect(pace.typicalPaceMps).toBeCloseTo(2,1);
    expect(describeRunLead(pace,SURE)).toMatchObject({tone:"slow",title:"You slowed down from 7 to 8 m."});
  });
  it("does not name a stretch that differs by less than one sample",()=>{
    const pace=describeWallPace(climb(height=>height>=7&&height<8?1.8:2));
    expect(pace.slowest).toBeUndefined();
    expect(describeRunLead(pace,SURE).tone).toBe("even");
  });
  it("leaves untracked height as a gap with no pace",()=>{
    const pace=describeWallPace(climb(()=>2,height=>height<6||height>=9));
    const gaps=pace.bands.filter(band=>band.state==="gap");
    expect(gaps.map(band=>band.fromMeters)).toEqual(expect.arrayContaining([6,7]));
    expect(gaps.every(band=>band.paceMps===undefined)).toBe(true);
    expect(pace.slowStretches).toEqual([]);
  });
  it("never names a slowest stretch from rough evidence",()=>{
    const pace=describeWallPace(climb(height=>height>=7&&height<8?.7:2));
    for(const confidence of [{split:"High",calibration:"Low"},{split:"Low",calibration:"High"}] as const){
      const lead=describeRunLead(pace,confidence);
      expect(lead.tone).toBe("rough");
      expect(lead.rawTime).toBeUndefined();
      expect(`${lead.title} ${lead.detail}`).not.toMatch(/7|slowed/);
    }
  });
  it("reports a pause only when it lasts longer than sampling jitter",()=>{
    const data=climb(()=>2);
    expect(describeWallPace(data).stalls).toEqual([]);
    const at=data.frames.findIndex(item=>item.smoothedWallCom!.yMeters>=6);
    const held=data.frames[at], wait=.6;
    const frames=[...data.frames.slice(0,at+1),
      ...[1,2,3,4,5,6].map(step=>({...held,rawTime:held.rawTime+step*.1,climbTime:held.rawTime+step*.1})),
      ...data.frames.slice(at+1).map(item=>({...item,rawTime:item.rawTime+wait,climbTime:item.climbTime+wait}))];
    const [stall]=describeWallPace({...data,frames,endRawTime:data.endRawTime+wait}).stalls;
    expect(stall.seconds).toBeCloseTo(.6,1);
    expect(stall.heightMeters).toBeCloseTo(held.smoothedWallCom!.yMeters,1);
  });
  it("says so when there is not enough tracking",()=>{
    const pace=describeWallPace({...result([]),settings:{sampleFps:10}} as unknown as BiomechanicsResult);
    expect(describeRunLead(pace,SURE)).toMatchObject({tone:"none"});
    expect(pace.typicalPaceMps).toBeUndefined();
  });
  it("matches a height to the nearest hold level",()=>{
    const holds=placeHolds();
    expect(holdLevel(0,holds)).toBe(1);
    expect(holdLevel(15,holds)).toBeGreaterThan(holdLevel(8,holds));
  });
});
