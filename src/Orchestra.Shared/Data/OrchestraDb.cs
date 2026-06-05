using Microsoft.EntityFrameworkCore;
using Orchestra.Shared.Models;

namespace Orchestra.Shared.Data;

public class OrchestraDb : DbContext
{
    public OrchestraDb(DbContextOptions<OrchestraDb> options) : base(options) { }

    public DbSet<Project> Projects => Set<Project>();
    public DbSet<AgentTask> Tasks => Set<AgentTask>();
    public DbSet<Job> Jobs => Set<Job>();
    public DbSet<JobEvent> JobEvents => Set<JobEvent>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<Project>(e =>
        {
            e.HasKey(p => p.Id);
            e.HasMany(p => p.Tasks).WithOne(t => t.Project).HasForeignKey(t => t.ProjectId);
            e.HasMany(p => p.Jobs).WithOne(j => j.Project).HasForeignKey(j => j.ProjectId).IsRequired(false);
        });

        modelBuilder.Entity<AgentTask>(e =>
        {
            e.HasKey(t => t.Id);
            e.HasOne(t => t.Parent).WithMany(t => t.Children).HasForeignKey(t => t.ParentId);
            e.HasOne(t => t.AssignedJob).WithMany().HasForeignKey(t => t.AssignedJobId);
            e.Property(t => t.Status).HasConversion<string>();
        });

        modelBuilder.Entity<Job>(e =>
        {
            e.HasKey(j => j.Id);
            e.HasOne(j => j.Task).WithMany().HasForeignKey(j => j.TaskId);
            e.Property(j => j.Status).HasConversion<string>();
        });

        modelBuilder.Entity<JobEvent>(e =>
        {
            e.HasKey(je => je.Id);
            e.HasIndex(je => new { je.JobId, je.CreatedAt });
        });
    }
}
