Start building out tasks for the orchestra project via the orch cli. We should be able to build out a set of features and todo's based on our specs to start completing. 


---


We need to add a spec regarding limits and concurrency. it wouldnt be hard to kick off a few thousand agents via orch cli and the jobs/tasks tooling. along with that we need to define a good working pattern for when agents can kick off more tasks and such, and what should be auto ran vs wait for human. i was thinking I kind of like the idea of having levels to the tasks, or types. where we might define a "feature" at a high level and there are tasks to implement that. i would say all tasks could be autoran if we were to "kick off" a feature. agents should never be allow to start features. they can define them and add more tasks to them if they want but they cant start them. i think then also if agents need to make adjustments to features mid implementation, we need some limit on follow up tasks. or those tasks need to be put into a queue or something for evaluation. im not sure about that flow. 

the goal here is that humans need to steer the ship. but we want agents to just work work work. and the orchestration aspect of worker vs architect vs PO vs testing whatever is all more hands off and automated based on decent patterns and practices.


---

look at all the tasks that are pending and determine if any are complete and can be closed. if any are stale or left over from testing (close those). and then pick up to three that can be worked on independently and trigger those off to run on an agent with gpt-5.4-nano or just choose one single one if thats easier.