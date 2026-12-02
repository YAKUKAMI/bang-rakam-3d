import {expect,test} from '@playwright/test';
import {applyChanges,brush,empty,geoJSON,inside,makeSampler,newBuilding,roadGraph,snap,type Manifest,type Road} from '../src/model';
import {envelope,parseProject} from '../src/storage';

const map:Manifest={version:1,bounds:[0,0,96,96],center:[619000,1851000],size:[4,4],cell:32,chunk:1600,chunks:[],counts:{},places:[],area:0,
  boundary:[[[[-1,-1],[97,-1],[97,97],[-1,97],[-1,-1]]]],boundaryProperties:{shapeName:'Test',shapeID:'test'},source:{}};
const sourceRoad:Road={id:'base',points:[[0,0],[100,0]],width:6,lanes:2,bridge:false,layer:0,kind:'residential',name:''};

test('DEM edits keep the source array immutable and interpolate in meters',()=>{
  const dem=new Float32Array(16).fill(40), original=empty();
  const next=brush(original,map,dem,[32,32],64,10,'raise');
  const sample=makeSampler(map,dem,next.terrain);
  expect(sample(32,32)).toBe(50);
  expect(sample(48,32)).toBe(47.5);
  expect(sample(96,96)).toBe(40);
  expect(dem.every(x=>x===40)).toBe(true);
  expect(original.terrain).toEqual({});
});

test('snapping connects same-level roads at a segment interior',()=>{
  const endpoint=snap([50,6],[sourceRoad],10);
  expect(endpoint).toEqual([50,0]);
  const graph=roadGraph([sourceRoad,{...sourceRoad,id:'new',points:[endpoint,[50,35]]},
    {...sourceRoad,id:'bridge',points:[[50,-14],[50,0],[50,14]],bridge:true,layer:1}]);
  expect(graph.edges.filter(e=>e.road==='base')).toHaveLength(2);
  expect(graph.edges.filter(e=>e.from==='50.00,0.00,0'||e.to==='50.00,0.00,0')).toHaveLength(3);
  expect(graph.nodes['50.00,0.00,1']).toEqual(endpoint);
  expect(graph.edges.some(e=>e.from==='50.00,0.00,0'&&e.to==='50.00,0.00,1')).toBe(false);
  const ramp=roadGraph([sourceRoad,{...sourceRoad,id:'bridge',points:[endpoint,[50,-35]],bridge:true,layer:1}]);
  expect(ramp.edges).toContainEqual({from:'50.00,0.00,0',to:'50.00,0.00,1',road:'bridge',lanes:2,width:6});
});

test('project roundtrip preserves immutable source edits and GeoJSON location',()=>{
  const a=newBuilding([0,0]), b=newBuilding([64,64]);
  const project={...empty(),buildings:{[a.id]:null,[b.id]:b}};
  expect(applyChanges([a],project.buildings)).toEqual([b]);
  expect(parseProject(JSON.parse(JSON.stringify(envelope(project))))).toEqual(project);
  const out=geoJSON(map,project);
  expect(out.features[0].geometry).toBeNull();
  expect(out.features[1].geometry?.type).toBe('Polygon');
  expect(()=>parseProject({version:1})).toThrow();
  expect(inside([8,8],[[[0,0],[10,0],[10,10],[0,10]],[[7,7],[9,7],[9,9],[7,9]]])).toBe(false);
});
