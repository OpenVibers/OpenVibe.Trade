'use strict';
const express=require('express');
const seo=require('openvibe-publishing/seo');
const { define }=require('./routes');
const { bounds,cursorOf }=require('../domain/releases');
const { explain }=require('./empty-reason');
const views=require('../render/releases');
function validate(query, now) { const range=bounds(query);cursorOf(query.cursor,range,new Date(now).toISOString().replace(/\.\d{3}Z$/,'Z')); }
function createReleasesApi(ctx) {
    const router=express.Router();
    define(router,'get','/releases','readReleases',async(req,res,next)=>{
        try{validate(req.query,ctx.store.now());}catch(err){return res.status(400).type('application/problem+json').set('Cache-Control','no-store').json({type:'about:blank',title:'Bad request',status:400,detail:err.message});}
        try{const result=await ctx.releases.list(req.query,'pass_on');if(!result.data.length&&result.withheld.length)explain(res,'withheld',result.withheld[0]);res.set('Cache-Control','public, max-age=60').json(result);}catch(err){next(err);}
    });
    return router;
}
function registerReleasePage(router,ctx) {
    define(router,'get','/releases','showReleases',async(req,res,next)=>{
        try{validate(req.query,ctx.store.now());}catch(err){return ctx.common.page(req,res,{status:400,title:'Invalid release range',body:'<h1>Invalid release range</h1><p>Use a UTC date or timestamp with seconds, and a limit from 1 to 500.</p><a href="/releases">Back to releases</a>'});}
        try{const result=await ctx.releases.list(req.query,'show'),canonical=ctx.urls.abs('/releases');ctx.common.page(req,res,{title:'US economic releases',canonical,
            decision:seo.evaluate({state:'published',visibility:'public',canonicalUrl:canonical,wordCount:0},{policy:{minWords:0}}),inlineStyles:[views.STYLES],body:views.releasesPage({result,now:ctx.store.now(),query:req.query})});}catch(err){next(err);}
    });
}
module.exports={createReleasesApi,registerReleasePage};
