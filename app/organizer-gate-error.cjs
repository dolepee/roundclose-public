'use strict';
class OrganizerGateError extends Error{
 constructor(message){super(message);this.name='OrganizerGateError';}
}
class TestnetLedgerDrift extends OrganizerGateError{}
class NativeDeploymentLedgerDrift extends TestnetLedgerDrift{
 constructor(message,latestObservedLedger){super(message);this.latestObservedLedger=latestObservedLedger;}
}
function requireCurrentLedger(actual,expected,message){
 if(Number.isSafeInteger(actual)&&actual>expected)throw new TestnetLedgerDrift(message);
 if(actual!==expected)throw new OrganizerGateError(message);
}
module.exports={OrganizerGateError,TestnetLedgerDrift,NativeDeploymentLedgerDrift,requireCurrentLedger};
