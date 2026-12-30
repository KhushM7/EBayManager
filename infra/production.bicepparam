// Production: the owner's real eBay account. Writes are on in approval mode: every eBay change still needs approval
// and passes the write gate. No test sign-in, no /mcp. Only the owner deploys this. To go back to read-only, set
// writeMode = 'off' and redeploy the infrastructure.
using 'main.bicep'

param env = 'production'
param location = readEnvironmentVariable('AZURE_LOCATION', 'francecentral')
param writeMode = 'approval'
// Claude is on, up to the $1 a day in src/rules.ts (the owner's decision). Set
// claudeDailyBudgetUsd = '0' to switch it off, then redeploy the infrastructure.
param claudeDailyBudgetUsd = ''
param ownerObjectId = readEnvironmentVariable('AZURE_OWNER_OBJECT_ID', '')
param sandboxConveniences = false
// The photo AI container (docs/imageai.md): a pinned ghcr.io tag; empty leaves it undeployed.
param imageAiImage = readEnvironmentVariable('IMAGEAI_IMAGE', '')
param imageAiKey = readEnvironmentVariable('IMAGEAI_DEPLOY_KEY', '')
