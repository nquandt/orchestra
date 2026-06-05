// Orchestra — Custom Azure resources
// These are resources that Aspire doesn't manage natively.
// Aspire handles: Container Apps, SQL, Service Bus, Storage
// This file handles: Sandbox Group, Foundry, ACR, RBAC

targetScope = 'resourceGroup'

@description('Base name for resources')
param baseName string = 'orchestra'

@description('Location for all resources')
param location string = resourceGroup().location

@description('Tags for all resources')
param tags object = {
  project: 'orchestra'
  managedBy: 'bicep'
}

// --- Container Registry ---

module acr 'modules/acr.bicep' = {
  name: 'acr-deployment'
  params: {
    name: '${baseName}acr${uniqueString(resourceGroup().id)}'
    location: location
    tags: tags
  }
}

// --- ACA Sandbox Group ---

module sandboxGroup 'modules/sandbox-group.bicep' = {
  name: 'sandbox-group-deployment'
  params: {
    name: '${baseName}-sandbox-group'
    location: location
    tags: tags
  }
}

// --- Azure AI Foundry ---

module foundry 'modules/foundry.bicep' = {
  name: 'foundry-deployment'
  params: {
    name: '${baseName}-foundry-${uniqueString(resourceGroup().id)}'
    location: location
    tags: tags
  }
}

// --- RBAC: Sandbox MI → Foundry ---

module rbac 'modules/rbac.bicep' = {
  name: 'rbac-deployment'
  params: {
    principalId: sandboxGroup.outputs.principalId
    foundryResourceId: foundry.outputs.id
  }
}

// --- Outputs ---

output acrLoginServer string = acr.outputs.loginServer
output acrName string = acr.outputs.registryName
output sandboxGroupName string = sandboxGroup.outputs.sandboxGroupName
output sandboxGroupPrincipalId string = sandboxGroup.outputs.principalId
output foundryEndpoint string = foundry.outputs.endpoint
output foundryName string = foundry.outputs.foundryName
